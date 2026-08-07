// ===========================
// Admin Fee Tiers Configuration
// ===========================
const QRIS_TIERS = [
    { min: 10000, max: 200000, admin: 3000 },
    { min: 200001, max: 500000, admin: 5000 },
    { min: 500001, max: 1000000, admin: 10000 },
    { min: 1000001, max: 1500000, admin: 15000 },
    { min: 1500001, max: 2000000, admin: 20000 },
];

const TRANSFER_TIERS = [
    { min: 10000, max: 200000, admin: 3000 },
    { min: 200001, max: 5000000, admin: 5000 },
    { min: 5000001, max: 10000000, admin: 10000 },
    { min: 10000001, max: 20000000, admin: 20000 },
    { min: 20000001, max: 50000000, admin: 25000 },
];

// ===========================
// State
// ===========================
let currentFeeType = 'auto';
let calcFeeType = 'qris';
let calcMode = 'nominal'; // 'nominal' or 'total'
let parsedTransactions = [];

// ===========================
// Helpers
// ===========================
function formatRupiah(num) {
    if (num === 0) return 'Rp 0';
    const isNegative = num < 0;
    const absNum = Math.abs(num);
    const formatted = absNum.toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.');
    return (isNegative ? '-' : '') + 'Rp ' + formatted;
}

function parseRupiahInput(str) {
    if (!str) return 0;
    const cleaned = str.replace(/[^0-9]/g, '');
    return parseInt(cleaned, 10) || 0;
}

function formatInputNumber(str) {
    const num = parseRupiahInput(str);
    if (num === 0) return '';
    return num.toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

function getTiers(type) {
    return (type === 'transfer' || type === 'tiket') ? TRANSFER_TIERS : QRIS_TIERS;
}

function getAdminFee(nominal, type) {
    const tiers = getTiers(type);
    for (const tier of tiers) {
        if (nominal >= tier.min && nominal <= tier.max) {
            return tier.admin;
        }
    }
    return null; // out of range
}

function getTierLabel(nominal, type) {
    const tiers = getTiers(type);
    for (const tier of tiers) {
        if (nominal >= tier.min && nominal <= tier.max) {
            return `Tier: ${formatRupiah(tier.min)} – ${formatRupiah(tier.max)}`;
        }
    }
    return 'Di luar jangkauan tarif';
}

/**
 * Given a total amount received, reverse-calculate the nominal (cash to give)
 * and admin fee. The approach: for each tier, check if (total - admin) falls 
 * within that tier's range.
 */
function reverseCalculate(total, type) {
    const tiers = getTiers(type);
    for (const tier of tiers) {
        const nominal = total - tier.admin;
        if (nominal >= tier.min && nominal <= tier.max) {
            return { nominal, admin: tier.admin };
        }
    }
    // If no tier matches, return null
    return null;
}

// ===========================
// Transaction Parser
// ===========================
function parseTransactions(rawText) {
    if (currentFeeType === 'tiket') {
        return parseTiketTransactions(rawText).map(tx => ({...tx, type: 'tiket'}));
    } else if (currentFeeType === 'transfer') {
        return parseTransferTransactions(rawText).map(tx => ({...tx, type: 'transfer'}));
    } else if (currentFeeType === 'qris') {
        const transactions = [];
        const blocks = rawText.split(/(?=RRN:)/i).filter(b => b.trim());
        for (const block of blocks) {
            const tx = parseTransactionBlock(block.trim());
            if (tx) {
                tx.type = 'qris';
                transactions.push(tx);
            }
        }
        return transactions;
    } else {
        return parseAutoTransactions(rawText);
    }
}

function parseAutoTransactions(rawText) {
    const transactions = [];
    const lines = rawText.split('\n').map(l => l.trim());
    
    let currentQrisBlock = [];
    
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (!line) continue;
        
        if (line.match(/^RRN:\s*[^\s|]+\s*\|\s*[\d.]+\s*WIB/i)) {
            currentQrisBlock.push(line);
            continue;
        }
        
        if (currentQrisBlock.length > 0) {
            currentQrisBlock.push(line);
            if (line.match(/^[+]\s*Rp/i)) {
                const tx = parseTransactionBlock(currentQrisBlock.join('\n'));
                if (tx) {
                    tx.type = 'qris';
                    transactions.push(tx);
                }
                currentQrisBlock = [];
            }
            continue;
        }
        
        if (line.toLowerCase().includes('tanggal') && line.toLowerCase().includes('nama reseller')) continue;
        
        const parts = line.split('\t');
        if (parts.length >= 4) {
            const col3Raw = parts[2].trim().replace(/\./g, '');
            const col4Raw = parts[3].trim().replace(/\./g, '');
            
            const isCol3Number = /^\d+$/.test(col3Raw) && parseInt(col3Raw, 10) > 0;
            const isCol4Number = /^\d+$/.test(col4Raw) && parseInt(col4Raw, 10) > 0;
            
            if (isCol3Number && !isCol4Number) {
                const amount = parseInt(col3Raw, 10);
                const time = parts[0].trim();
                const reseller = parts[1].trim();
                const ket = parts[3].trim();
                
                let bank = getBankFromKet(ket);
                
                transactions.push({
                    rrn: '-',
                    time: time,
                    bank: bank,
                    customerName: `${reseller} | ${ket}`,
                    amount: amount,
                    isPayment: false,
                    type: 'tiket'
                });
            } else if (isCol4Number && !isCol3Number) {
                const amount = parseInt(col4Raw, 10);
                const time = parts[0].trim();
                const reseller = parts[1].trim();
                const ket = parts[2].trim();
                
                let bank = getBankFromKet(ket);
                
                transactions.push({
                    rrn: '-',
                    time: time,
                    bank: bank,
                    customerName: `${reseller} | ${ket}`,
                    amount: amount,
                    isPayment: false,
                    type: 'transfer'
                });
            }
        }
    }
    
    if (currentQrisBlock.length > 0) {
        const tx = parseTransactionBlock(currentQrisBlock.join('\n'));
        if (tx) {
            tx.type = 'qris';
            transactions.push(tx);
        }
    }
    
    return transactions;
}

function getBankFromKet(ket) {
    let bank = 'OTHER';
    const upper = ket.toUpperCase();
    if (upper.includes('BCA')) bank = 'BCA';
    else if (upper.includes('BRI')) bank = 'BRI';
    else if (upper.includes('MANDIRI')) bank = 'MANDIRI';
    else if (upper.includes('BNI')) bank = 'BNI';
    else if (upper.includes('DANA')) bank = 'DANA';
    else if (upper.includes('BSI') || upper.includes('SYARIAH')) bank = 'BSI';
    return bank;
}

function parseTiketTransactions(rawText) {
    const transactions = [];
    const lines = rawText.split('\n').map(l => l.trim()).filter(l => l);
    
    for (const line of lines) {
        if (line.toLowerCase().includes('tanggal') && line.toLowerCase().includes('nama reseller')) continue;
        
        const parts = line.split('\t');
        if (parts.length >= 4) {
            const time = parts[0].trim();
            const reseller = parts[1].trim();
            const amountStr = parts[2].trim();
            const ket = parts[3].trim();
            
            const amount = parseInt(amountStr.replace(/\./g, ''), 10);
            if (isNaN(amount) || amount <= 0) continue;
            
            let bank = 'OTHER';
            if (ket.toUpperCase().includes('BCA')) bank = 'BCA';
            else if (ket.toUpperCase().includes('BRI')) bank = 'BRI';
            else if (ket.toUpperCase().includes('MANDIRI')) bank = 'MANDIRI';
            else if (ket.toUpperCase().includes('BNI')) bank = 'BNI';
            else if (ket.toUpperCase().includes('DANA')) bank = 'DANA';
            else if (ket.toUpperCase().includes('BSI')) bank = 'BSI';
            
            transactions.push({
                rrn: '-',
                time: time,
                bank: bank,
                customerName: `${reseller} | ${ket}`,
                amount: amount,
                isPayment: false
            });
        }
    }
    return transactions;
}

function parseTransferTransactions(rawText) {
    const transactions = [];
    const lines = rawText.split('\n').map(l => l.trim()).filter(l => l);
    
    for (const line of lines) {
        const parts = line.split('\t');
        if (parts.length >= 4) {
            const time = parts[0].trim();
            const reseller = parts[1].trim();
            const ket = parts[2].trim();
            const amountStr = parts[3].trim();
            
            const amount = parseInt(amountStr.replace(/\./g, ''), 10);
            if (isNaN(amount) || amount <= 0) continue;
            
            let bank = 'OTHER';
            if (ket.toUpperCase().includes('BCA')) bank = 'BCA';
            else if (ket.toUpperCase().includes('BRI')) bank = 'BRI';
            else if (ket.toUpperCase().includes('MANDIRI')) bank = 'MANDIRI';
            else if (ket.toUpperCase().includes('BNI')) bank = 'BNI';
            else if (ket.toUpperCase().includes('DANA')) bank = 'DANA';
            else if (ket.toUpperCase().includes('BSI')) bank = 'BSI';
            
            transactions.push({
                rrn: '-',
                time: time,
                bank: bank,
                customerName: `${reseller} | ${ket}`,
                amount: amount,
                isPayment: false
            });
        }
    }
    return transactions;
}

function parseTransactionBlock(block) {
    const lines = block.split('\n').map(l => l.trim()).filter(l => l);
    
    if (lines.length < 3) return null;
    
    // Parse RRN and time
    const rrnMatch = lines[0].match(/RRN:\s*([^\s|]+)\s*\|\s*([\d.]+)\s*WIB/i);
    const rrn = rrnMatch ? rrnMatch[1] : '';
    const time = rrnMatch ? rrnMatch[2] + ' WIB' : '';
    
    // Parse bank name and customer name
    let bank = '';
    let customerName = '';
    
    for (const line of lines) {
        const paymentMatch = line.match(/Menerima pembayaran dari\s+(.+?)\s+a\.n\.\s*(.+)/i);
        if (paymentMatch) {
            bank = paymentMatch[1].trim();
            customerName = paymentMatch[2].trim();
        }
    }
    
    // Parse amount
    let amount = 0;
    for (const line of lines) {
        const amountMatch = line.match(/[+]\s*Rp\s*([\d.]+)/i);
        if (amountMatch) {
            amount = parseInt(amountMatch[1].replace(/\./g, ''), 10);
        }
    }
    
    if (amount === 0) return null;
    
    return { rrn, time, bank, customerName, amount, isPayment: false };
}

function getBankClass(bank) {
    const b = bank.toUpperCase();
    if (b.includes('DANA')) return 'bank-dana';
    if (b.includes('BNI')) return 'bank-bni';
    if (b.includes('BRI')) return 'bank-bri';
    if (b.includes('BCA')) return 'bank-bca';
    if (b.includes('MANDIRI')) return 'bank-mandiri';
    if (b.includes('SYARIAH') || b.includes('BSI')) return 'bank-bsi';
    return 'bank-other';
}

function getBankShort(bank) {
    const b = bank.toUpperCase();
    if (b.includes('DANA')) return 'DANA';
    if (b.includes('BNI')) return 'BNI';
    if (b.includes('BRI')) return 'BRI';
    if (b.includes('BCA')) return 'BCA';
    if (b.includes('MANDIRI')) return 'MANDIRI';
    if (b.includes('SYARIAH') || b.includes('BSI')) return 'BSI';
    return bank.substring(0, 8);
}

// ===========================
// Render Functions
// ===========================
function renderResults(transactions) {
    const tbody = document.getElementById('resultsBody');
    const tfoot = document.getElementById('resultsFoot');
    const summaryCards = document.getElementById('summaryCards');
    const resultsSection = document.getElementById('resultsSection');
    
    if (transactions.length === 0) {
        summaryCards.style.display = 'none';
        resultsSection.style.display = 'none';
        showToast('Tidak ada transaksi yang ditemukan', 'error');
        return;
    }
    
    let totalReceived = 0;
    let totalAdmin = 0;
    let totalCash = 0;
    let validCount = 0;
    let paymentCount = 0;
    
    let rows = '';
    
    transactions.forEach((tx, idx) => {
        const txType = tx.type || 'qris';
        const result = reverseCalculate(tx.amount, txType);
        
        let adminFee = 0;
        let cashOut = 0;
        let status = '';
        let statusClass = '';
        
        if (tx.isPayment) {
            // Jika di-checklist sebagai Pembayaran: tidak ada admin fee dan tidak ada tunai keluar
            adminFee = 0;
            cashOut = 0;
            status = '✓ Bayar';
            statusClass = 'status-ok';
            validCount++;
            paymentCount++;
        } else if (result) {
            adminFee = result.admin;
            cashOut = result.nominal;
            status = '✓ OK';
            statusClass = 'status-ok';
            validCount++;
        } else if (tx.amount < 10000) {
            adminFee = 0;
            cashOut = tx.amount;
            status = '⚠ Min';
            statusClass = 'status-warn';
        } else {
            // Try to find the closest match
            const tiers = getTiers(txType);
            const maxTier = tiers[tiers.length - 1];
            if (tx.amount > maxTier.max + maxTier.admin) {
                status = '⚠ Over';
                statusClass = 'status-warn';
                adminFee = 0;
                cashOut = tx.amount;
            } else {
                // Fallback: assume the amount IS the nominal
                const fee = getAdminFee(tx.amount, currentFeeType);
                if (fee !== null) {
                    adminFee = fee;
                    cashOut = tx.amount;
                    status = '≈ Est.';
                    statusClass = 'status-warn';
                } else {
                    adminFee = 0;
                    cashOut = tx.amount;
                    status = '? N/A';
                    statusClass = 'status-error';
                }
            }
        }
        
        totalReceived += tx.amount;
        totalAdmin += adminFee;
        totalCash += cashOut;
        
        let typeBadge = '';
        if (txType === 'qris') typeBadge = '<span class="bank-badge bank-other" style="background: rgba(99, 102, 241, 0.15); color: #818cf8;">QRIS</span>';
        else if (txType === 'transfer') typeBadge = '<span class="bank-badge bank-other" style="background: rgba(139, 92, 246, 0.15); color: #a78bfa;">TRF</span>';
        else if (txType === 'tiket') typeBadge = '<span class="bank-badge bank-other" style="background: rgba(245, 158, 11, 0.15); color: #fbbf24;">TIKET</span>';
        
        rows += `
            <tr>
                <td class="row-number">${idx + 1}</td>
                <td>${typeBadge}</td>
                <td class="rrn-cell" title="RRN: ${tx.rrn}">${tx.rrn || '-'}</td>
                <td>${tx.time}</td>
                <td><span class="bank-badge ${getBankClass(tx.bank)}">${getBankShort(tx.bank)}</span></td>
                <td class="customer-name" title="${tx.customerName}">${tx.customerName}</td>
                <td class="text-right amount-cell">${formatRupiah(tx.amount)}</td>
                <td class="text-right amount-cell admin-amount">${adminFee > 0 ? formatRupiah(adminFee) : '-'}</td>
                <td class="text-right amount-cell cash-amount">${formatRupiah(cashOut)}</td>
                <td class="text-center">
                    <input type="checkbox" class="payment-toggle" data-index="${idx}" ${tx.isPayment ? 'checked' : ''} title="Tandai sebagai QRIS Pembayaran (Tanpa Admin)">
                </td>
                <td><span class="status-badge ${statusClass}">${status}</span></td>
            </tr>
        `;
    });
    
    tbody.innerHTML = rows;
    
    // Add event listeners to checkboxes
    document.querySelectorAll('.payment-toggle').forEach(checkbox => {
        checkbox.addEventListener('change', (e) => {
            const index = parseInt(e.target.dataset.index, 10);
            parsedTransactions[index].isPayment = e.target.checked;
            renderResults(parsedTransactions);
        });
    });
    
    tfoot.innerHTML = `
        <tr>
            <td colspan="6">Total (${transactions.length} transaksi)</td>
            <td class="text-right amount-cell">${formatRupiah(totalReceived)}</td>
            <td class="text-right amount-cell admin-amount">${formatRupiah(totalAdmin)}</td>
            <td class="text-right amount-cell cash-amount">${formatRupiah(totalCash)}</td>
            <td colspan="2"></td>
        </tr>
    `;    
    // Update summary cards
    document.getElementById('totalReceived').textContent = formatRupiah(totalReceived);
    document.getElementById('totalAdmin').textContent = formatRupiah(totalAdmin);
    document.getElementById('totalCash').textContent = formatRupiah(totalCash);
    document.getElementById('totalCount').textContent = transactions.length;
    document.getElementById('totalPaymentCount').textContent = paymentCount;
    
    summaryCards.style.display = 'grid';
    resultsSection.style.display = 'block';
}

// ===========================
// Calculator Logic
// ===========================
function calculateFromNominal(nominal) {
    const admin = getAdminFee(nominal, calcFeeType);
    const results = document.getElementById('calcResults');
    
    if (admin === null) {
        if (nominal > 0) {
            results.style.display = 'block';
            document.getElementById('calcNominal').textContent = formatRupiah(nominal);
            document.getElementById('calcAdmin').textContent = 'Di luar jangkauan';
            document.getElementById('calcAdmin').style.color = 'var(--error)';
            document.getElementById('calcTotal').textContent = '-';
            document.getElementById('calcTierInfo').textContent = 'Nominal tidak termasuk dalam tier yang tersedia';
        } else {
            results.style.display = 'none';
        }
        return;
    }
    
    const total = nominal + admin;
    
    results.style.display = 'block';
    document.getElementById('calcNominal').textContent = formatRupiah(nominal);
    document.getElementById('calcAdmin').textContent = formatRupiah(admin);
    document.getElementById('calcAdmin').style.color = '';
    document.getElementById('calcTotal').textContent = formatRupiah(total);
    document.getElementById('calcTierInfo').textContent = getTierLabel(nominal, calcFeeType);
}

function calculateFromTotal(total) {
    const results = document.getElementById('calcResults');
    
    if (total <= 0) {
        results.style.display = 'none';
        return;
    }
    
    const result = reverseCalculate(total, calcFeeType);
    
    if (result) {
        results.style.display = 'block';
        document.getElementById('calcNominal').textContent = formatRupiah(result.nominal);
        document.getElementById('calcAdmin').textContent = formatRupiah(result.admin);
        document.getElementById('calcAdmin').style.color = '';
        document.getElementById('calcTotal').textContent = formatRupiah(total);
        document.getElementById('calcTierInfo').textContent = getTierLabel(result.nominal, calcFeeType);
    } else {
        results.style.display = 'block';
        document.getElementById('calcNominal').textContent = '-';
        document.getElementById('calcAdmin').textContent = 'Tidak ditemukan';
        document.getElementById('calcAdmin').style.color = 'var(--error)';
        document.getElementById('calcTotal').textContent = formatRupiah(total);
        document.getElementById('calcTierInfo').textContent = 'Total tidak cocok dengan tier yang tersedia';
    }
}

function updateCalcLabels() {
    const label1 = document.getElementById('calcResLabel1');
    const label2 = document.getElementById('calcResLabel2');
    const inputLabel = document.getElementById('calcInputLabel');
    const input = document.getElementById('calcInput');
    
    if (calcMode === 'nominal') {
        inputLabel.textContent = 'Nominal Tunai (Rp)';
        input.placeholder = '200.000';
        label1.textContent = 'Nominal Tunai';
        label2.textContent = 'Total Bayar via QRIS';
    } else {
        inputLabel.textContent = 'Total Bayar via QRIS (Rp)';
        input.placeholder = '203.000';
        label1.textContent = 'Tunai Keluar';
        label2.textContent = 'Total Diterima';
    }
}

// ===========================
// Export CSV
// ===========================
function exportCSV() {
    if (parsedTransactions.length === 0) return;
    
    let csv = 'No,Tipe,RRN,Waktu,Bank,Nama,Diterima,Admin,Tunai Keluar,Status\n';
    
    parsedTransactions.forEach((tx, idx) => {
        let admin = 0;
        let cash = 0;
        let status = '';
        const txType = tx.type || 'qris';
        
        if (tx.isPayment) {
            admin = 0;
            cash = 0;
            status = 'Pembayaran';
        } else {
            const result = reverseCalculate(tx.amount, txType);
            if (result) {
                admin = result.admin;
                cash = result.nominal;
                status = 'OK';
            } else if (tx.amount < 10000) {
                cash = tx.amount;
                status = 'Under Min';
            } else {
                cash = tx.amount;
                status = 'Out of Range';
            }
        }
        
        csv += `${idx + 1},${txType},"${tx.rrn}","${tx.time}","${tx.bank}","${tx.customerName}",${tx.amount},${admin},${cash},${status}\n`;
    });
    
    const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const now = new Date();
    const dateStr = now.toISOString().slice(0, 10);
    a.download = `transaksi_tarik_tunai_${dateStr}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    
    showToast('File CSV berhasil diunduh', 'success');
}

// ===========================
// Toast Notification
// ===========================
function showToast(message, type = 'info') {
    const container = document.getElementById('toastContainer');
    const toast = document.createElement('div');
    toast.className = `toast toast-${type}`;
    
    const icons = {
        success: '✓',
        error: '✕',
        info: 'ℹ',
    };
    
    toast.innerHTML = `<span style="font-weight:700;font-size:1rem;">${icons[type] || '•'}</span> ${message}`;
    container.appendChild(toast);
    
    setTimeout(() => {
        toast.classList.add('toast-out');
        setTimeout(() => toast.remove(), 300);
    }, 3000);
}

// ===========================
// Sample Data
// ===========================
const SAMPLE_DATA = `RRN: 1r2kknb64895 | 19.20 WIB
ALFA 1 (NMID: ID2026563785834)
Menerima pembayaran dari DANA a.n. *******

+ Rp 38.000

RRN: 1r2kfno00682 | 19.15 WIB
ALFA 1 (NMID: ID2026563785834)
Menerima pembayaran dari DANA a.n. 08**********

+ Rp 50.000

RRN: 1r2j7nf19264 | 18.31 WIB
ALFA 1 (NMID: ID2026563785834)
Menerima pembayaran dari DANA a.n. DE**********

+ Rp 200.000

RRN: 1r2irnd09971 | 18.16 WIB
ALFA 1 (NMID: ID2026563785834)
Menerima pembayaran dari DANA a.n. 08***********

+ Rp 50.000

RRN: e071863fa81a | 17.05 WIB
ALFA 1 (NMID: ID2026563785834)
Menerima pembayaran dari BNI a.n. **RIS SUKA**AR

+ Rp 203.000

RRN: 190105938945 | 16.51 WIB
ALFA 1 (NMID: ID2026563785834)
Menerima pembayaran dari BRI a.n. **AN ARDI****AH

+ Rp 203.000

RRN: 1r2flmq39334 | 16.21 WIB
ALFA 1 (NMID: ID2026563785834)
Menerima pembayaran dari DANA a.n. *******

+ Rp 1.010.000

RRN: 608463759227 | 15.39 WIB
ALFA 1 (NMID: ID2026563785834)
Menerima pembayaran dari BANK MANDIRI a.n. **KY *RI ****ORO

+ Rp 203.000

RRN: 1r2ccmd51478 | 14.25 WIB
ALFA 1 (NMID: ID2026563785834)
Menerima pembayaran dari DANA a.n. VI*************

+ Rp 165.000

RRN: 898253456631 | 13.32 WIB
ALFA 1 (NMID: ID2026563785834)
Menerima pembayaran dari BANK SYARIAH INDONESIA a.n. **TA ****ATI

+ Rp 29.000

RRN: 1r2aplx69709 | 13.25 WIB
ALFA 1 (NMID: ID2026563785834)
Menerima pembayaran dari DANA a.n. *******

+ Rp 500.000

RRN: 1r2aem749580 | 13.14 WIB
ALFA 1 (NMID: ID2026563785834)
Menerima pembayaran dari DANA a.n. ****

+ Rp 428.000

RRN: 1r288m716944 | 11.56 WIB
ALFA 1 (NMID: ID2026563785834)
Menerima pembayaran dari DANA a.n. 08**********

+ Rp 5

RRN: 255506243 | 11.56 WIB
ALFA 1 (NMID: ID2026563785834)
Menerima pembayaran dari BCA a.n. **FA **ALY ****AHA

+ Rp 5`;

// ===========================
// Event Listeners
// ===========================
document.addEventListener('DOMContentLoaded', () => {
    // Set current date
    const now = new Date();
    const options = { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' };
    document.getElementById('currentDate').textContent = now.toLocaleDateString('id-ID', options);
    
    // Tab Navigation
    document.querySelectorAll('.tab-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            const tab = btn.dataset.tab;
            
            document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
            
            document.querySelectorAll('.tab-content').forEach(t => t.classList.remove('active'));
            document.getElementById(tab + 'Tab').classList.add('active');
        });
    });
    
    // Fee Type Toggle (Parser)
    document.querySelectorAll('#feeTypeToggle .toggle-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            document.querySelectorAll('#feeTypeToggle .toggle-btn').forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
            currentFeeType = btn.dataset.type;
            
            // Re-render if there are parsed transactions
            if (parsedTransactions.length > 0) {
                renderResults(parsedTransactions);
            }
        });
    });
    
    // Fee Type Toggle (Calculator)
    document.querySelectorAll('#calcFeeType .toggle-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            document.querySelectorAll('#calcFeeType .toggle-btn').forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
            calcFeeType = btn.dataset.type;
            
            // Update labels (terutama saat beralih ke/dari QRIS Bayar)
            updateCalcLabels();
            
            // Recalculate
            const val = parseRupiahInput(document.getElementById('calcInput').value);
            if (val > 0) {
                if (calcMode === 'nominal') calculateFromNominal(val);
                else calculateFromTotal(val);
            }
        });
    });
    
    // Calculator Mode Toggle
    document.querySelectorAll('.calc-mode-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            document.querySelectorAll('.calc-mode-btn').forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
            calcMode = btn.dataset.mode;
            updateCalcLabels();
            
            // Recalculate
            const val = parseRupiahInput(document.getElementById('calcInput').value);
            if (val > 0) {
                if (calcMode === 'nominal') calculateFromNominal(val);
                else calculateFromTotal(val);
            } else {
                document.getElementById('calcResults').style.display = 'none';
            }
        });
    });
    
    // Calculator Input
    const calcInput = document.getElementById('calcInput');
    calcInput.addEventListener('input', () => {
        const raw = calcInput.value;
        const num = parseRupiahInput(raw);
        
        // Format display
        const cursorPos = calcInput.selectionStart;
        const formatted = formatInputNumber(raw);
        const prevLen = raw.length;
        calcInput.value = formatted;
        
        // Adjust cursor position
        const diff = formatted.length - prevLen;
        calcInput.setSelectionRange(cursorPos + diff, cursorPos + diff);
        
        if (num > 0) {
            if (calcMode === 'nominal') calculateFromNominal(num);
            else calculateFromTotal(num);
        } else {
            document.getElementById('calcResults').style.display = 'none';
        }
    });
    
    // Quick amount buttons
    document.querySelectorAll('.quick-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            const amount = parseInt(btn.dataset.amount, 10);
            calcInput.value = formatInputNumber(amount.toString());
            calcMode = 'nominal';
            document.querySelectorAll('.calc-mode-btn').forEach(b => b.classList.remove('active'));
            document.getElementById('modeNominal').classList.add('active');
            updateCalcLabels();
            calculateFromNominal(amount);
        });
    });
    
    // Parse button
    document.getElementById('btnParse').addEventListener('click', () => {
        const rawText = document.getElementById('rawInput').value.trim();
        if (!rawText) {
            showToast('Silakan paste data transaksi terlebih dahulu', 'error');
            return;
        }
        
        parsedTransactions = parseTransactions(rawText);
        renderResults(parsedTransactions);
        
        if (parsedTransactions.length > 0) {
            showToast(`${parsedTransactions.length} transaksi berhasil diproses`, 'success');
        }
    });
    
    // Clear button
    document.getElementById('btnClear').addEventListener('click', () => {
        document.getElementById('rawInput').value = '';
        document.getElementById('summaryCards').style.display = 'none';
        document.getElementById('resultsSection').style.display = 'none';
        parsedTransactions = [];
        showToast('Data telah dihapus', 'info');
    });
    
    // Sample data button
    document.getElementById('btnPasteSample').addEventListener('click', () => {
        document.getElementById('rawInput').value = SAMPLE_DATA;
        showToast('Contoh data dimuat', 'info');
    });
    
    // Export button
    document.getElementById('btnExport').addEventListener('click', exportCSV);
});
