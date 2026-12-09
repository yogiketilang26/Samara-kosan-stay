import React from 'react';
import { FileText, Radio, Send, Trash2 } from 'lucide-react';
import { ActivityLog } from '../../types';
import { database } from '../../lib/supabase';
import { confirmAction } from '../../context/NotificationContext';

export interface LocalShiftLogEntry {
  id: number;
  author: string;
  time: string;
  text: string;
  urgent: boolean;
}

interface StaffShiftLogPanelProps {
  newLogText: string;
  setNewLogText: (val: string) => void;
  newLogUrgent: boolean;
  setNewLogUrgent: (val: boolean) => void;
  onAddShiftLog: (e: React.FormEvent) => void;
  activityLogs: ActivityLog[];
  refetchActivityLogs: () => Promise<any>;
  shiftLogs: LocalShiftLogEntry[];
  setShiftLogs: React.Dispatch<React.SetStateAction<LocalShiftLogEntry[]>>;
  showToast: (text: string, type?: 'success' | 'error' | 'info') => void;
}

export const StaffShiftLogPanel: React.FC<StaffShiftLogPanelProps> = ({
  newLogText,
  setNewLogText,
  newLogUrgent,
  setNewLogUrgent,
  onAddShiftLog,
  activityLogs,
  refetchActivityLogs,
  shiftLogs,
  setShiftLogs,
  showToast
}) => {
  const shiftRelatedActivityLogs = activityLogs.filter(
    (l) => l.action.includes('STAFF_') || l.action.includes('SHIFT') || l.action.includes('MEMO')
  );

  return (
    <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
      {/* Log Input Form */}
      <div className="bg-slate-900 border border-slate-800 rounded-3xl p-5 sm:p-6 shadow-xl space-y-4">
        <div>
          <h2 className="text-base font-black text-white uppercase tracking-wider font-display flex items-center gap-2">
            <FileText size={18} className="text-teal-400" />
            <span>Tambah Catatan Shift</span>
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Tuliskan pesan serah terima untuk staf jaga shift berikutnya
          </p>
        </div>

        <form onSubmit={onAddShiftLog} className="space-y-3">
          <div>
            <textarea
              rows={4}
              required
              value={newLogText}
              onChange={(e) => setNewLogText(e.target.value)}
              placeholder="Tuliskan catatan kejadian penting, titipan paket penghuni, atau instruksi serah terima shift..."
              className="w-full bg-slate-950 border border-slate-800 rounded-xl p-3 text-xs text-white placeholder-slate-500 outline-none focus:border-teal-500 resize-none font-medium leading-relaxed"
            />
          </div>

          <div className="flex items-center gap-2">
            <input
              type="checkbox"
              id="urgent-log"
              checked={newLogUrgent}
              onChange={(e) => setNewLogUrgent(e.target.checked)}
              className="w-4 h-4 rounded border-slate-800 text-rose-500 focus:ring-rose-500/20 bg-slate-950 cursor-pointer"
            />
            <label htmlFor="urgent-log" className="text-xs font-bold text-rose-400 cursor-pointer">
              Tandai Sebagai Instruksi Mendesak / Prioritas
            </label>
          </div>

          <button
            type="submit"
            className="w-full py-2.5 rounded-xl bg-teal-600 hover:bg-teal-500 text-white font-bold text-xs flex items-center justify-center gap-2 transition-colors cursor-pointer shadow-md"
          >
            <Send size={13} />
            <span>Simpan ke Buku Log Shift</span>
          </button>
        </form>
      </div>

      {/* Shift Logs Timeline List */}
      <div className="lg:col-span-2 bg-slate-900 border border-slate-800 rounded-3xl p-5 sm:p-6 shadow-xl space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-black text-white uppercase tracking-wider font-display flex items-center gap-2">
            <Radio size={16} className="text-teal-400 animate-pulse" />
            <span>Riwayat Serah Terima Jaga & Memo Masuk</span>
          </h2>
          <span className="text-xs text-slate-400 font-mono">
            {shiftRelatedActivityLogs.length + shiftLogs.length} Catatan Aktif
          </span>
        </div>

        <div className="space-y-3 max-h-[500px] overflow-y-auto pr-1">
          {shiftRelatedActivityLogs.map((log) => {
            const isUrgent = log.action === 'STAFF_MEMO_URGENT' || log.action === 'STAFF_MEMO_CRITICAL';
            return (
              <div
                key={`act-${log.id}`}
                className={`p-4 rounded-2xl border transition-all ${
                  isUrgent
                    ? 'bg-rose-950/30 border-rose-700/60 text-slate-100 shadow-lg'
                    : 'bg-slate-950/80 border-slate-800 text-slate-200'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="font-bold text-white text-xs">{log.user_name || 'Staff Lapangan'}</span>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[9px] font-black uppercase tracking-wider ${
                        isUrgent
                          ? 'bg-rose-500/20 text-rose-400 border border-rose-500/30 animate-pulse'
                          : 'bg-teal-500/10 text-teal-400 border border-teal-500/20'
                      }`}
                    >
                      {isUrgent ? 'URGENT MEMO' : 'LIVE SYNC'}
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-[10px] text-slate-400 font-mono">
                      {new Date(log.created_at).toLocaleTimeString('id-ID', {
                        hour: '2-digit',
                        minute: '2-digit'
                      })}{' '}
                      WIB
                    </span>
                    <button
                      onClick={async () => {
                        if (!(await confirmAction('Hapus catatan log ini?'))) return;
                        try {
                          await database.deleteActivityLog(log.id);
                          await refetchActivityLogs();
                          showToast('Catatan log dihapus.');
                        } catch (err: any) {
                          showToast(err.message || 'Gagal menghapus catatan.', 'error');
                        }
                      }}
                      className="p-1 rounded-lg bg-slate-900 hover:bg-rose-950/60 text-slate-400 hover:text-rose-400 border border-slate-800 transition-colors cursor-pointer"
                      title="Hapus catatan"
                    >
                      <Trash2 size={11} />
                    </button>
                  </div>
                </div>
                <p className="text-xs mt-2 leading-relaxed text-slate-200 font-medium">{log.details}</p>
              </div>
            );
          })}

          {shiftLogs.map((log) => (
            <div
              key={log.id}
              className={`p-4 rounded-2xl border transition-all ${
                log.urgent
                  ? 'bg-rose-950/20 border-rose-800/40 text-slate-200'
                  : 'bg-slate-950 border-slate-800 text-slate-300'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="font-bold text-white text-xs">{log.author}</span>
                  {log.urgent && (
                    <span className="px-2 py-0.5 rounded-full text-[9px] font-black uppercase tracking-wider bg-rose-500/20 text-rose-400 border border-rose-500/30">
                      Urgent
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-[10px] text-slate-500 font-mono">{log.time}</span>
                  <button
                    onClick={async () => {
                      if (!(await confirmAction('Hapus catatan shift lokal ini?'))) return;
                      setShiftLogs((prev) => {
                        const updated = prev.filter((item) => item.id !== log.id);
                        try {
                          localStorage.setItem('samara_staff_shift_logs', JSON.stringify(updated));
                        } catch {}
                        return updated;
                      });
                      showToast('Catatan shift dihapus.');
                    }}
                    className="p-1 rounded-lg bg-slate-900 hover:bg-rose-950/60 text-slate-400 hover:text-rose-400 border border-slate-800 transition-colors cursor-pointer"
                    title="Hapus catatan"
                  >
                    <Trash2 size={11} />
                  </button>
                </div>
              </div>

              <p className="text-xs mt-2 leading-relaxed text-slate-200 font-medium">{log.text}</p>
            </div>
          ))}

          {shiftRelatedActivityLogs.length === 0 && shiftLogs.length === 0 && (
            <div className="text-center py-12 text-slate-500 bg-slate-950/40 rounded-2xl border border-dashed border-slate-800 p-6">
              <FileText size={32} className="mx-auto mb-2 opacity-30 text-slate-400" />
              <p className="text-xs font-bold text-slate-300">Belum ada catatan serah terima shift</p>
              <p className="text-[11px] text-slate-500 mt-1">
                Gunakan formulir di sebelah kiri untuk meninggalkan catatan ke shift berikutnya atau kirim memo darurat.
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
