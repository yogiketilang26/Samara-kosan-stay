import React from 'react';
import { AlertTriangle } from 'lucide-react';
import { Budget } from '../../types';
import { database } from '../../lib/supabase';
import { formatRupiah } from '../../utils/formatCurrency';
import { confirmAction } from '../../context/NotificationContext';

interface TaxAndCompliancePanelProps {
  estimatedPbjtTax10: number;
  securityDepositHeld2100: number;
  totalInflow: number;
  budgets: Budget[];
}

export const TaxAndCompliancePanel: React.FC<TaxAndCompliancePanelProps> = ({
  estimatedPbjtTax10,
  securityDepositHeld2100,
  totalInflow,
  budgets
}) => {
  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 animate-fade-in">
      {/* Tax Compliance Panel (Module 11) */}
      <div className="bg-white rounded-3xl p-5 border border-gray-100 shadow-xs space-y-4">
        <div className="flex justify-between items-center border-b border-gray-100 pb-3">
          <div>
            <span className="text-[10px] text-gray-400 font-bold uppercase font-mono tracking-wider block">
              Pajak Kota PBJT & PPh Final
            </span>
            <h3 className="text-sm font-bold text-slate-800 font-display">
              Kepatuhan Pajak Daerah Kota (DKI Jakarta / Depok 10%)
            </h3>
          </div>
        </div>

        <div className="p-4 bg-slate-900 text-white rounded-2xl flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
          <div className="space-y-1">
            <span className="text-[9px] text-[#64748B] font-bold font-mono block">
              ESTIMASI KEWAJIBAN PAJAK DAERAH KOS PBJT (10% DARI OMSET SEWA)
            </span>
            <div className="text-xl font-black text-amber-400 font-mono">
              {formatRupiah(estimatedPbjtTax10)}
            </div>
            <p className="text-[9px] text-[#64748B] font-sans">
              Terpisah dari Dana Titipan Deposit Penghuni (COA 2100: {formatRupiah(securityDepositHeld2100)}). Penyetoran tanggal 15 setiap bulan.
            </p>
          </div>
          <button
            onClick={async () => {
              const taxBalance = estimatedPbjtTax10;
              if (taxBalance <= 0) {
                alert('Bagus! Tidak ada kewajiban pajak terutang saat ini.');
                return;
              }
              if (
                await confirmAction(
                  `Catat penyetoran pajak PBJT senilai ${formatRupiah(taxBalance)} ke Kas Daerah melalui Surat Setoran Pajak Daerah (SSPD)?`
                )
              ) {
                try {
                  await database.recordFinancialExpense(
                    5400,
                    1010,
                    taxBalance,
                    'Penyetoran SSPD Pajak PBJT Daerah 10%',
                    'Pajak & Retribusi Daerah'
                  );
                  database.logActivity('System Finance', 'PAY_TAX_PBJT', `Penyetoran pajak daerah Rp ${taxBalance}`);
                  alert('Sukses! Pajak daerah PBJT berhasil dicatat dan Jurnal double-entry ter-posting.');
                } catch (err: any) {
                  alert('Gagal menyetorkan pajak: ' + err.message);
                }
              }
            }}
            className="bg-[#10b981] hover:bg-emerald-600 text-white text-[11px] font-bold px-4 py-2.5 rounded-xl cursor-pointer shadow-xs self-stretch sm:self-auto text-center font-sans"
          >
            Bayar Pajak Daerah (SSPD)
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs font-semibold">
          <div className="p-3 bg-slate-50 border border-slate-100 rounded-xl">
            <span className="text-[9px] text-[#64748B] font-mono block">ESTIMASI BEBAN PPh FINAL (0.5%)</span>
            <div className="text-sm font-bold text-slate-800 font-mono mt-1">
              {formatRupiah(totalInflow * 0.005)}
            </div>
            <p className="text-[8px] text-[#64748B] font-normal leading-relaxed mt-0.5 font-sans">
              PPh Final PP No. 55 Tahun 2022 atas omset usaha kos mikro.
            </p>
          </div>
          <div className="p-3 bg-slate-50 border border-slate-100 rounded-xl">
            <span className="text-[9px] text-[#64748B] font-mono block">STATUS KEPATUHAN PAJAK</span>
            <span className="inline-block bg-emerald-50 border border-emerald-200 text-brand-green text-[9px] font-extrabold px-2 py-0.5 rounded-full mt-2 uppercase font-mono">
              Taat Pajak (Compliant)
            </span>
          </div>
        </div>
      </div>

      {/* Budgeting vs Realization (Module 10) */}
      <div className="bg-white rounded-3xl p-5 border border-gray-100 shadow-xs space-y-4">
        <h4 className="text-sm font-bold text-slate-800 font-display">
          Pengendalian & Perencanaan Anggaran Operasional
        </h4>
        <div className="space-y-4 font-sans">
          {budgets.map((b) => {
            const percent = Math.min(100, Math.round((b.spent / b.limit) * 100));
            const exceeded = b.spent > b.limit;
            return (
              <div key={b.id} className="space-y-1.5 text-xs font-medium">
                <div className="flex justify-between items-center font-bold">
                  <span className="text-slate-800 truncate max-w-[200px]">{b.category}</span>
                  <span className={`font-mono text-[11px] ${exceeded ? 'text-red-500 animate-pulse' : 'text-slate-500'}`}>
                    {percent}% ({formatRupiah(b.spent)} / {formatRupiah(b.limit)})
                  </span>
                </div>
                <div className="w-full bg-slate-100 h-2 rounded-full overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all duration-500 ${
                      exceeded ? 'bg-red-500' : 'bg-emerald-500'
                    }`}
                    style={{ width: `${percent}%` }}
                  />
                </div>
                {exceeded && (
                  <p className="text-[9px] text-red-500 font-sans flex items-center gap-1">
                    <AlertTriangle size={10} className="shrink-0 animate-bounce" />
                    Peringatan: Anggaran terlampaui sebesar **{formatRupiah(b.spent - b.limit)}** (Varian Negatif!)
                  </p>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};
