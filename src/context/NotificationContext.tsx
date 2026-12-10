import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { 
  Bell, Sparkles, Activity, Calendar, X, CheckCircle, 
  AlertCircle, ShieldAlert, DollarSign, Hammer, User, Clock
} from 'lucide-react';
import { getSupabaseClient, getIsSupabaseConfigured, realtimeManager } from '../lib/supabase';
import { Booking, ActivityLog } from '../types';

export type ToastType = 'info' | 'success' | 'warning' | 'error' | 'booking' | 'activity';

export interface Toast {
  id: string;
  title: string;
  message: string;
  type: ToastType;
  timestamp: Date;
  duration?: number; // duration in ms, defaults to 5000
}

export interface ConfirmActionOptions {
  title?: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  variant?: 'danger' | 'warning' | 'primary';
}

type ConfirmResolver = (options: ConfirmActionOptions) => Promise<boolean>;
let globalConfirmResolver: ConfirmResolver | null = null;

type PromptResolver = (message: string, defaultValue?: string) => Promise<string | null>;
let globalPromptResolver: PromptResolver | null = null;

export function promptAction(message: string, defaultValue = ''): Promise<string | null> {
  if (globalPromptResolver) {
    return globalPromptResolver(message, defaultValue);
  }
  return Promise.resolve(defaultValue || null);
}

export function confirmAction(messageOrOptions: string | ConfirmActionOptions): Promise<boolean> {
  const opts: ConfirmActionOptions =
    typeof messageOrOptions === 'string'
      ? { message: messageOrOptions }
      : messageOrOptions;

  const lower = (opts.message || '').toLowerCase();
  const isDestructive = /hapus|write-off|unmatch|batalkan/.test(lower);
  const isWarning = /reset|kembalikan/.test(lower);

  const normalized: ConfirmActionOptions = {
    title:
      opts.title ||
      (isDestructive
        ? 'Konfirmasi Penghapusan Data'
        : isWarning
        ? 'Konfirmasi Reset Sistem'
        : 'Konfirmasi Perubahan Data'),
    message: opts.message,
    confirmLabel:
      opts.confirmLabel ||
      (isDestructive ? 'Ya, Hapus' : isWarning ? 'Ya, Reset' : 'Ya, Lanjutkan'),
    cancelLabel: opts.cancelLabel || 'Batal',
    variant: opts.variant || (isDestructive ? 'danger' : isWarning ? 'warning' : 'primary')
  };

  if (globalConfirmResolver) {
    return globalConfirmResolver(normalized);
  }
  return Promise.resolve(true);
}

interface NotificationContextType {
  toasts: Toast[];
  addToast: (toast: Omit<Toast, 'id' | 'timestamp'>) => void;
  removeToast: (id: string) => void;
  confirmAction: (messageOrOptions: string | ConfirmActionOptions) => Promise<boolean>;
  promptAction: (message: string, defaultValue?: string) => Promise<string | null>;
}

const NotificationContext = createContext<NotificationContextType | undefined>(undefined);

export const NotificationProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [activeConfirm, setActiveConfirm] = useState<{
    options: ConfirmActionOptions;
    resolve: (confirmed: boolean) => void;
  } | null>(null);
  const [activePrompt, setActivePrompt] = useState<{
    message: string;
    value: string;
    resolve: (result: string | null) => void;
  } | null>(null);

  useEffect(() => {
    globalConfirmResolver = (options: ConfirmActionOptions) => {
      return new Promise<boolean>((resolve) => {
        setActiveConfirm({ options, resolve });
      });
    };
    globalPromptResolver = (message: string, defaultValue = '') => {
      return new Promise<string | null>((resolve) => {
        setActivePrompt({ message, value: defaultValue, resolve });
      });
    };
    return () => {
      globalConfirmResolver = null;
      globalPromptResolver = null;
    };
  }, []);

  const handleConfirmChoice = useCallback((confirmed: boolean) => {
    setActiveConfirm((prev) => {
      if (prev) {
        prev.resolve(confirmed);
      }
      return null;
    });
  }, []);

  const handlePromptSubmit = useCallback((submitted: boolean) => {
    setActivePrompt((prev) => {
      if (prev) {
        prev.resolve(submitted ? prev.value : null);
      }
      return null;
    });
  }, []);

  // Function to remove a toast
  const removeToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((toast) => toast.id !== id));
  }, []);

  // Function to add a toast
  const addToast = useCallback((toast: Omit<Toast, 'id' | 'timestamp'>) => {
    const id = `toast-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
    const newToast: Toast = {
      ...toast,
      id,
      timestamp: new Date(),
      duration: toast.duration ?? 5000,
    };

    setToasts((prev) => [...prev, newToast]);

    // Setup auto-dismissal
    if (newToast.duration && newToast.duration > 0) {
      setTimeout(() => {
        removeToast(id);
      }, newToast.duration);
    }
  }, [removeToast]);

  // Intercept window.alert so native browser alerts never block or fail inside preview iframes
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const originalAlert = window.alert;
    window.alert = (rawMsg?: any) => {
      const msg = String(rawMsg ?? '');
      const lower = msg.toLowerCase();
      const isErr = /gagal|\[x\]|error|ditolak|tidak valid|maksimal/.test(lower);
      const isWarn = /harap|pilih minimal|\[!\]|peringatan|mohon tunggu/.test(lower);
      const isSuccess = /sukses|berhasil|\[ok\]|terkirim|tersimpan|disetujui/.test(lower);
      addToast({
        title: isErr ? 'Peringatan Sistem' : isWarn ? 'Perhatian' : isSuccess ? 'Berhasil' : 'Informasi Sistem',
        message: msg,
        type: isErr ? 'error' : isWarn ? 'warning' : isSuccess ? 'success' : 'info',
        duration: 5500
      });
    };
    return () => {
      window.alert = originalAlert;
    };
  }, [addToast]);

  // Real-time integration (Supabase + Local events)
  useEffect(() => {
    const isConfigured = getIsSupabaseConfigured();
    const client = getSupabaseClient();
    let bookingChannel: any = null;
    let activityChannel: any = null;

    // A helper to translate activity action categories into nice descriptions/icons
    const handleNewActivityLog = (log: Partial<ActivityLog>) => {
      const action = log.action || 'ACTIVITY';
      const detail = log.detail || '';
      
      let title = 'Aktivitas Sistem';
      let type: ToastType = 'activity';

      if (action.includes('LOGIN')) {
        title = '🔑 Admin Masuk Sesi';
        type = 'info';
      } else if (action.includes('CREATE_BOOKING')) {
        title = '📝 Booking Dibuat';
        type = 'booking';
      } else if (action.includes('UPDATE_BOOKING')) {
        title = '🔄 Booking Diperbarui';
        type = 'booking';
      } else if (action.includes('UPDATE_PAYMENT') || action.includes('PAID')) {
        title = '💰 Pembayaran Diterima';
        type = 'success';
      } else if (action.includes('MAINTENANCE')) {
        title = '🔧 Perbaikan Unit';
        type = 'warning';
      } else if (action.includes('DELETE')) {
        title = '🗑️ Data Dihapus';
        type = 'error';
      } else if (action.includes('CREATE')) {
        title = '➕ Data Ditambahkan';
        type = 'success';
      }

      addToast({
        title,
        message: detail,
        type,
        duration: 6000, // keep activity logs a bit longer
      });
    };

    // A helper to translate booking updates into beautiful toast messages
    const handleBookingChange = (type: 'INSERT' | 'UPDATE', booking: Partial<Booking>) => {
      const tenant = booking.tenant_name || 'Pelanggan';
      const room = booking.room_number || 'N/A';
      const status = booking.status || 'pending';

      if (type === 'INSERT') {
        addToast({
          title: '🆕 Pesanan Kamar Masuk!',
          message: `${tenant} memesan Kamar ${room}. Menunggu verifikasi admin.`,
          type: 'booking',
          duration: 7000,
        });
      } else if (type === 'UPDATE') {
        let title = '🔔 Update Booking';
        let toastType: ToastType = 'info';
        let detailMsg = `Sewa ${tenant} di Kamar ${room} diperbarui.`;

        if (status === 'approved') {
          title = '✅ Booking Disetujui';
          toastType = 'success';
          detailMsg = `Booking ${tenant} untuk Kamar ${room} telah disetujui & diverifikasi!`;
        } else if (status === 'rejected') {
          title = '❌ Booking Ditolak';
          toastType = 'error';
          detailMsg = `Booking ${tenant} untuk Kamar ${room} ditolak.`;
        } else if (status === 'checkout') {
          title = '🚪 Tenant Check-out';
          toastType = 'warning';
          detailMsg = `${tenant} telah check-out dari Kamar ${room}.`;
        }

        addToast({
          title,
          message: detailMsg,
          type: toastType,
          duration: 7000,
        });
      }
    };

    // 1. SUPABASE REALTIME SUBSCRIPTION
    let unsubscribeBookings = () => {};
    let unsubscribeActivity = () => {};
    let unsubscribeFacilities = () => {};

    if (isConfigured && client) {
      console.log('[NOTIFICATION SYSTEM] Setting up Supabase real-time listeners via realtimeManager...');
      
      // Listen to new bookings using the centralized subscription manager to share channels and avoid WebSocket leaks
      unsubscribeBookings = realtimeManager.subscribe('bookings', {}, (payload: any) => {
        if (payload.eventType === 'POLLING_REFRESH') return;
        console.log('[NOTIFICATION SYSTEM] Received booking change:', payload);
        if (payload.eventType === 'INSERT') {
          handleBookingChange('INSERT', payload.new);
        } else if (payload.eventType === 'UPDATE') {
          handleBookingChange('UPDATE', payload.new);
        }
      });

      // Listen to new activity logs using the centralized subscription manager
      unsubscribeActivity = realtimeManager.subscribe('activity_logs', {}, (payload: any) => {
        if (payload.eventType === 'POLLING_REFRESH') return;
        console.log('[NOTIFICATION SYSTEM] Received activity log:', payload);
        if (payload.eventType === 'INSERT') {
          handleNewActivityLog(payload.new);
        }
      });

      // Listen to changes in facilities table
      unsubscribeFacilities = realtimeManager.subscribe('facilities', {}, (payload: any) => {
        if (payload.eventType === 'POLLING_REFRESH') return;
        console.log('[NOTIFICATION SYSTEM] Received facility update:', payload);
        const { eventType, new: newRow, old: oldRow } = payload;
        const facName = newRow?.name || oldRow?.name || 'Fasilitas';

        if (eventType === 'INSERT') {
          addToast({
            title: '✨ Master Fasilitas Baru',
            message: `Fasilitas "${facName}" telah ditambahkan ke data Master Fasilitas.`,
            type: 'success',
            duration: 6000,
          });
        } else if (eventType === 'UPDATE') {
          addToast({
            title: '🔄 Master Fasilitas Diperbarui',
            message: `Fasilitas "${facName}" telah diperbarui secara real-time.`,
            type: 'info',
            duration: 6000,
          });
        } else if (eventType === 'DELETE') {
          addToast({
            title: '🗑️ Fasilitas Dihapus',
            message: `Fasilitas "${facName}" telah dihapus dari Master Fasilitas.`,
            type: 'error',
            duration: 6000,
          });
        }
      });
    }

    // 2. SANDBOX OFFLINE EVENT LISTENERS
    // Setup listeners for custom local events triggered from offline writes
    const handleLocalActivity = (e: Event) => {
      const customEvent = e as CustomEvent;
      if (customEvent.detail) {
        handleNewActivityLog(customEvent.detail);
      }
    };

    const handleLocalBooking = (e: Event) => {
      const customEvent = e as CustomEvent;
      if (customEvent.detail) {
        const { type, booking } = customEvent.detail;
        handleBookingChange(type, booking);
      }
    };

    window.addEventListener('samara_activity_log', handleLocalActivity);
    window.addEventListener('samara_booking_change', handleLocalBooking);

    return () => {
      // Cleanup Supabase subscriptions safely using central unsubscribe
      unsubscribeBookings();
      unsubscribeActivity();
      unsubscribeFacilities();

      // Cleanup local event listeners
      window.removeEventListener('samara_activity_log', handleLocalActivity);
      window.removeEventListener('samara_booking_change', handleLocalBooking);
    };
  }, [addToast]);

  return (
    <NotificationContext.Provider value={{ toasts, addToast, removeToast, confirmAction, promptAction }}>
      {children}
      <ToastContainer toasts={toasts} removeToast={removeToast} />
      <AnimatePresence>
        {activeConfirm && (
          <div
            className="fixed inset-0 z-[100000] bg-slate-950/65 backdrop-blur-xs flex items-center justify-center p-4"
            onClick={() => handleConfirmChoice(false)}
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.94, y: 12 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.94, y: 12 }}
              transition={{ duration: 0.16 }}
              onClick={(e) => e.stopPropagation()}
              className="bg-white border border-slate-200 rounded-3xl max-w-md w-full p-6 shadow-2xl space-y-4 text-left font-sans"
            >
              <div className="flex items-start gap-3.5">
                <div
                  className={`w-11 h-11 rounded-2xl flex items-center justify-center shrink-0 border ${
                    activeConfirm.options.variant === 'danger'
                      ? 'bg-rose-50 text-rose-600 border-rose-200'
                      : activeConfirm.options.variant === 'warning'
                      ? 'bg-amber-50 text-amber-600 border-amber-200'
                      : 'bg-emerald-50 text-[#2E6F40] border-emerald-200'
                  }`}
                >
                  {activeConfirm.options.variant === 'danger' ? (
                    <ShieldAlert className="w-5 h-5" />
                  ) : activeConfirm.options.variant === 'warning' ? (
                    <AlertCircle className="w-5 h-5" />
                  ) : (
                    <CheckCircle className="w-5 h-5" />
                  )}
                </div>
                <div className="space-y-1 flex-1 min-w-0">
                  <h3 className="text-base font-extrabold text-[#3A444D] font-display tracking-tight">
                    {activeConfirm.options.title}
                  </h3>
                  <p className="text-xs text-[#64748B] leading-relaxed whitespace-pre-line font-medium">
                    {activeConfirm.options.message}
                  </p>
                </div>
              </div>

              <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => handleConfirmChoice(false)}
                  className="px-4 py-2.5 rounded-xl text-xs font-bold text-[#64748B] bg-slate-100 hover:bg-slate-200 transition-colors cursor-pointer"
                >
                  {activeConfirm.options.cancelLabel || 'Batal'}
                </button>
                <button
                  type="button"
                  onClick={() => handleConfirmChoice(true)}
                  className={`px-5 py-2.5 rounded-xl text-xs font-extrabold text-white shadow-md transition-all cursor-pointer ${
                    activeConfirm.options.variant === 'danger'
                      ? 'bg-rose-600 hover:bg-rose-700'
                      : activeConfirm.options.variant === 'warning'
                      ? 'bg-amber-500 hover:bg-amber-600 text-slate-950'
                      : 'bg-[#2E6F40] hover:bg-emerald-700'
                  }`}
                >
                  {activeConfirm.options.confirmLabel || 'Ya, Lanjutkan'}
                </button>
              </div>
            </motion.div>
          </div>
        )}
        {activePrompt && (
          <div
            className="fixed inset-0 z-[100000] bg-slate-950/65 backdrop-blur-xs flex items-center justify-center p-4"
            onClick={() => handlePromptSubmit(false)}
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.94, y: 12 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.94, y: 12 }}
              transition={{ duration: 0.16 }}
              onClick={(e) => e.stopPropagation()}
              className="bg-white border border-slate-200 rounded-3xl max-w-md w-full p-6 shadow-2xl space-y-4 text-left font-sans"
            >
              <div className="space-y-1.5">
                <h3 className="text-base font-extrabold text-[#3A444D] font-display tracking-tight">
                  Input Data Sistem
                </h3>
                <p className="text-xs text-[#64748B] leading-relaxed whitespace-pre-line font-medium">
                  {activePrompt.message}
                </p>
              </div>

              <input
                type="text"
                autoFocus
                value={activePrompt.value}
                onChange={(e) =>
                  setActivePrompt((prev) => (prev ? { ...prev, value: e.target.value } : null))
                }
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handlePromptSubmit(true);
                  } else if (e.key === 'Escape') {
                    e.preventDefault();
                    handlePromptSubmit(false);
                  }
                }}
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-xs font-semibold text-slate-900 outline-none focus:border-[#2E6F40] focus:ring-2 focus:ring-emerald-500/20"
              />

              <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => handlePromptSubmit(false)}
                  className="px-4 py-2.5 rounded-xl text-xs font-bold text-[#64748B] bg-slate-100 hover:bg-slate-200 transition-colors cursor-pointer"
                >
                  Batal
                </button>
                <button
                  type="button"
                  onClick={() => handlePromptSubmit(true)}
                  className="px-5 py-2.5 rounded-xl text-xs font-extrabold text-white bg-[#2E6F40] hover:bg-emerald-700 shadow-md transition-all cursor-pointer"
                >
                  Simpan
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </NotificationContext.Provider>
  );
};

export const useNotification = () => {
  const context = useContext(NotificationContext);
  if (!context) {
    throw new Error('useNotification must be used inside a NotificationProvider');
  }
  return context;
};

// --- COMPONENT: TOAST CONTAINER & CARDS ---

const ToastContainer: React.FC<{ toasts: Toast[]; removeToast: (id: string) => void }> = ({ toasts, removeToast }) => {
  return (
    <div className="fixed bottom-6 right-6 z-[99999] flex flex-col gap-3 max-w-sm w-full pointer-events-none px-4 sm:px-0">
      <AnimatePresence mode="popLayout">
        {toasts.map((toast) => (
          <ToastCard key={toast.id} toast={toast} onClose={() => removeToast(toast.id)} />
        ))}
      </AnimatePresence>
    </div>
  );
};

const ToastCard: React.FC<{ toast: Toast; onClose: () => void }> = ({ toast, onClose }) => {
  const [hovered, setHovered] = useState(false);

  // Pick nice background, borders, and icons
  const config = {
    booking: {
      bg: 'bg-emerald-50/95 border-emerald-100',
      text: 'text-emerald-900',
      icon: <Calendar className="w-5 h-5 text-emerald-600 animate-pulse" />,
      accent: 'bg-emerald-500',
      progressBar: 'bg-emerald-500',
    },
    activity: {
      bg: 'bg-indigo-50/95 border-indigo-100',
      text: 'text-indigo-900',
      icon: <Activity className="w-5 h-5 text-indigo-600" />,
      accent: 'bg-indigo-500',
      progressBar: 'bg-indigo-500',
    },
    success: {
      bg: 'bg-green-50/95 border-green-100',
      text: 'text-green-900',
      icon: <CheckCircle className="w-5 h-5 text-green-600" />,
      accent: 'bg-green-500',
      progressBar: 'bg-green-500',
    },
    error: {
      bg: 'bg-rose-50/95 border-rose-100',
      text: 'text-rose-900',
      icon: <ShieldAlert className="w-5 h-5 text-rose-600" />,
      accent: 'bg-rose-500',
      progressBar: 'bg-rose-500',
    },
    warning: {
      bg: 'bg-amber-50/95 border-amber-100',
      text: 'text-amber-900',
      icon: <AlertCircle className="w-5 h-5 text-amber-600" />,
      accent: 'bg-amber-500',
      progressBar: 'bg-amber-500',
    },
    info: {
      bg: 'bg-sky-50/95 border-sky-100',
      text: 'text-sky-900',
      icon: <Bell className="w-5 h-5 text-sky-600" />,
      accent: 'bg-sky-500',
      progressBar: 'bg-sky-500',
    }
  }[toast.type] || {
    bg: 'bg-white border-slate-100',
    text: 'text-slate-900',
    icon: <Bell className="w-5 h-5 text-slate-600" />,
    accent: 'bg-slate-500',
    progressBar: 'bg-slate-500',
  };

  const formattedTime = toast.timestamp.toLocaleTimeString('id-ID', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit'
  });

  return (
    <motion.div
      layout
      initial={{ opacity: 0, y: 50, scale: 0.9, x: 20 }}
      animate={{ opacity: 1, y: 0, scale: 1, x: 0 }}
      exit={{ opacity: 0, scale: 0.85, x: 50, transition: { duration: 0.2 } }}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      className={`pointer-events-auto relative overflow-hidden backdrop-blur-md rounded-2xl border ${config.bg} shadow-xl p-4 flex gap-3 transition-shadow duration-300 ${hovered ? 'shadow-2xl' : ''}`}
    >
      {/* Accent strip on left */}
      <div className={`absolute left-0 top-0 bottom-0 w-[5px] ${config.accent}`} />

      {/* Main Content Row */}
      <div className="flex-1 flex gap-3 pl-1.5">
        <div className="flex-shrink-0 mt-0.5">
          {config.icon}
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex justify-between items-start gap-2">
            <h4 className={`text-sm font-semibold tracking-tight ${config.text} truncate`}>
              {toast.title}
            </h4>
            <span className="text-[10px] text-slate-400 font-mono flex items-center gap-1 flex-shrink-0">
              <Clock className="w-2.5 h-2.5" />
              {formattedTime}
            </span>
          </div>
          <p className="text-xs text-slate-600 font-normal leading-relaxed mt-1">
            {toast.message}
          </p>
        </div>
      </div>

      {/* Close button */}
      <button 
        onClick={onClose}
        className="text-slate-400 hover:text-slate-600 hover:bg-slate-100/50 p-1 rounded-full flex-shrink-0 self-start transition-colors duration-150"
      >
        <X className="w-3.5 h-3.5" />
      </button>

      {/* Animated progress bar at the bottom */}
      {!hovered && toast.duration && (
        <motion.div 
          initial={{ width: '100%' }}
          animate={{ width: '0%' }}
          transition={{ duration: toast.duration / 1000, ease: 'linear' }}
          className={`absolute bottom-0 left-0 h-1 ${config.progressBar}`}
        />
      )}
    </motion.div>
  );
};
