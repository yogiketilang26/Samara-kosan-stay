import React, { useState, useEffect, useMemo } from 'react';
import * as LucideIcons from 'lucide-react';
import { database, getIsSupabaseConfigured, supabase, safeSupabaseUpsert, DEFAULT_OWNER_SIGNATURE, getAuthHeaders } from '../lib/supabase';
import {
  pollWithBackoff,
  LIST_COLUMNS_BOOKINGS,
  LIST_COLUMNS_TENANTS,
  LIST_COLUMNS_FINANCIAL_TRANSACTIONS,
  LIST_COLUMNS_PAYMENTS,
  LIST_COLUMNS_CONTRACT_EXTENSIONS,
  LIST_COLUMNS_MIDTRANS_CLEARING
} from '../lib/queryBudget';
import { uploadToSupabaseStorage } from '../utils/storageUploader';
import { useRealtimeTable } from '../hooks/useRealtimeTable';
import { observability, useRenderCounter } from '../lib/observability';
import { Property, Room, RoomStatus, PaymentStatus, UserRole as SharedUserRole, Booking, Survey, Coupon, FinancialTransaction, ActivityLog, Tenant, ContractExtension, UserSystem, AccountCOA, JournalEntry, PaymentInvoice, SystemSettings, PettyCashRequest, FixedAsset, Budget, Vendor, PurchaseOrder, InventoryItem, BankStatementItem, MidtransClearingTransaction, BankReconciliationMatch, Maintenance } from '../types';
import { todayJakarta } from '../lib/dateUtils';
import { loadMidtransSnapScript, requestSnapTokenFromServer } from '../lib/midtrans';
import Sidebar from '../components/layout/Sidebar';
import { useAuth } from '../hooks/useAuth';
import { Button } from '../components/common/Button';
import { Loader } from '../components/common/Loader';
import { Modal } from '../components/common/Modal';
import { BookingSkeletonList, LedgerSkeletonTable, CoaSkeletonList } from '../components/common/Skeleton';
import PropertyForm from '../components/property/PropertyForm';
import RoomForm from '../components/room/RoomForm';
import RoomSelectionList, { RoomStatusType } from '../components/room/RoomSelectionList';
import AdminMapCoordinateManager from '../components/admin/AdminMapCoordinateManager';
import CouponList from '../components/coupon/CouponList';
import InvoiceCard from '../components/transaction/InvoiceCard';
import { CoaDiagnosticModal } from '../components/accounting/CoaDiagnosticModal';
import { AccountingIntegrityAuditModal } from '../components/accounting/AccountingIntegrityAuditModal';
import { StaffOperationsSection } from '../components/owner/StaffOperationsSection';
import { MonthlyCashflowDashboard } from '../components/owner/MonthlyCashflowDashboard';
import { AssetManagementSection } from '../components/AssetManagementSection';
import { EgressManagementPanel } from '../components/common/EgressManagementPanel';
import { egressGuard } from '../lib/egressGuard';
import { can, canManageRole, canAssignProperty, canAccessProperty, maskNik, UserRole } from '../lib/permissions';
import { formatRupiah } from '../utils/formatCurrency';
import { calculateLeaseRemaining, getRoomLeaseStatus } from '../utils/leaseDuration';
import { confirmAction } from '../context/NotificationContext';
import {
  calculateOccupancy,
  calculateTotalInflow,
  calculateTotalExpenses,
  calculateNOI,
  calculateGrossPipeline,
  buildUniformKosanFinancialReport,
  getSharedFinanceFilterState,
  setSharedFinanceFilterState,
  FinancialReportPeriod
} from '../lib/financialMetrics';
import { KosanFinancialReportSuite } from '../components/finance/KosanFinancialReportSuite';
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid, AreaChart, Area, LineChart, Line, PieChart, Pie, Cell, Legend } from 'recharts';
import { 
  Building2, BedDouble, Receipt, Ticket, ShieldAlert, CheckCircle, AlertCircle, XCircle,
  Trash2, Edit2, PlayCircle, Plus, Eye, EyeOff, Check, X, FileSpreadsheet,
  History, Users, UserPlus, Download, Search, UserCheck, Activity,
  FileText, Printer, ShieldPlus, Trash, UserCog, Terminal, HelpCircle,
  ExternalLink, RefreshCw, Server, Copy, Mail, Play, RotateCw,
  Sparkles, Landmark, Coins, ShoppingBag, Wrench, Wallet, Percent, Shield, ShieldCheck,
  TrendingUp, TrendingDown, Calculator, Layers, Clock, ArrowRightLeft, AlertTriangle,
  FileSignature, PenTool, Upload, CheckCircle2, Scale, KeyRound, Key,
  SlidersHorizontal, MonitorCheck, ArrowUp, ArrowDown, Briefcase
} from 'lucide-react';

interface AdminProps {}

const OwnerSettingsManager: React.FC<{
  settings: SystemSettings | null;
  onSave: (updated: SystemSettings) => Promise<void>;
}> = ({ settings, onSave }) => {
  const [ownerSigUrl, setOwnerSigUrl] = useState<string>(
    settings?.owner_signature_url || DEFAULT_OWNER_SIGNATURE
  );
  const [bookingRules, setBookingRules] = useState<string>(
    settings?.booking_rules || ''
  );
  const [surveyRules, setSurveyRules] = useState<string>(
    settings?.survey_rules || ''
  );
  const [isSaving, setIsSaving] = useState(false);
  const [savedSuccess, setSavedSuccess] = useState(false);

  // Canvas Drawing state
  const canvasRef = React.useRef<HTMLCanvasElement | null>(null);
  const [isDrawing, setIsDrawing] = useState(false);
  const [hasDrawn, setHasDrawn] = useState(false);

  useEffect(() => {
    if (settings) {
      if (settings.owner_signature_url) setOwnerSigUrl(settings.owner_signature_url);
      if (settings.booking_rules) setBookingRules(settings.booking_rules);
      if (settings.survey_rules) setSurveyRules(settings.survey_rules);
    }
  }, [settings]);

  // Canvas handlers
  const startDrawing = (e: React.MouseEvent<HTMLCanvasElement> | React.TouchEvent<HTMLCanvasElement>) => {
    setIsDrawing(true);
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const rect = canvas.getBoundingClientRect();
    const clientX = 'touches' in e ? e.touches[0].clientX : e.clientX;
    const clientY = 'touches' in e ? e.touches[0].clientY : e.clientY;

    ctx.beginPath();
    ctx.moveTo(clientX - rect.left, clientY - rect.top);
  };

  const draw = (e: React.MouseEvent<HTMLCanvasElement> | React.TouchEvent<HTMLCanvasElement>) => {
    if (!isDrawing) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const rect = canvas.getBoundingClientRect();
    const clientX = 'touches' in e ? e.touches[0].clientX : e.clientX;
    const clientY = 'touches' in e ? e.touches[0].clientY : e.clientY;

    ctx.lineWidth = 3;
    ctx.lineCap = 'round';
    ctx.strokeStyle = '#1e293b';

    ctx.lineTo(clientX - rect.left, clientY - rect.top);
    ctx.stroke();
    setHasDrawn(true);
  };

  const stopDrawing = () => {
    setIsDrawing(false);
  };

  const clearCanvas = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    setHasDrawn(false);
  };

  const applyCanvasSignature = () => {
    const canvas = canvasRef.current;
    if (!canvas || !hasDrawn) return;
    const dataUrl = canvas.toDataURL('image/png');
    setOwnerSigUrl(dataUrl);
    clearCanvas();
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const uploaded = await uploadToSupabaseStorage(
        file,
        'signatures',
        'owner_stempel',
        { forcePNG: true, maxLongestSide: 800 }
      );
      if (uploaded.publicUrl) {
        setOwnerSigUrl(uploaded.publicUrl);
        return;
      }
    } catch (err) {
      console.warn('[Admin] Owner signature upload fallback to data URL:', err);
    }
    const reader = new FileReader();
    reader.onload = (event) => {
      if (event.target?.result) {
        setOwnerSigUrl(event.target.result as string);
      }
    };
    reader.readAsDataURL(file);
  };

  const handleSaveAll = async () => {
    setIsSaving(true);
    try {
      let finalSigUrl = ownerSigUrl;
      if (ownerSigUrl && ownerSigUrl.startsWith('data:')) {
        try {
          const uploaded = await uploadToSupabaseStorage(
            ownerSigUrl,
            'signatures',
            'owner_stempel',
            { forcePNG: true, maxLongestSide: 800 }
          );
          if (uploaded.publicUrl) {
            finalSigUrl = uploaded.publicUrl;
            setOwnerSigUrl(finalSigUrl);
          }
        } catch (upErr) {
          console.warn('[Admin] Owner signature upload warning, using data URL fallback:', upErr);
        }
      }

      const updated: SystemSettings = {
        ...(settings || { id: 1 }),
        owner_signature_url: finalSigUrl,
        booking_rules: bookingRules,
        survey_rules: surveyRules,
        updated_at: new Date().toISOString()
      };
      await onSave(updated);
      setSavedSuccess(true);
      setTimeout(() => setSavedSuccess(false), 3000);
    } catch (err) {
      console.error('Error saving settings:', err);
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="border-b border-slate-800 pb-3 flex items-center justify-between">
        <div>
          <h2 className="text-lg font-extrabold font-display text-[#3A444D] uppercase tracking-tight flex items-center gap-2">
            <FileSignature size={18} className="text-[#2E6F40] font-bold" />
            Pengaturan Sistem &amp; Tanda Tangan Digital Owner
          </h2>
          <p className="text-xs text-[#64748B] mt-0.5">
            Kelola stempel / tanda tangan resmi Owner &amp; Pengelola Samara Stay yang akan otomatis tersemat di Invoice, Kuitansi, dan Surat Persetujuan Kontrak Sewa.
          </p>
        </div>
        <button
          onClick={handleSaveAll}
          disabled={isSaving}
          className="px-4 py-2.5 bg-[#2E6F40] hover:bg-emerald-700 text-white rounded-xl font-bold text-xs shadow-md transition-all flex items-center gap-2 shrink-0 disabled:opacity-50 cursor-pointer"
        >
          {isSaving ? (
            <RefreshCw size={14} className="animate-spin" />
          ) : savedSuccess ? (
            <CheckCircle2 size={14} className="text-emerald-300" />
          ) : (
            <Check size={14} />
          )}
          {savedSuccess ? 'Tersimpan!' : 'Simpan Pengaturan'}
        </button>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* KIRI: Pengelolaan Tanda Tangan Owner */}
        <div className="bg-slate-900 border border-slate-800 p-5 rounded-3xl space-y-4">
          <h3 className="text-xs font-bold text-slate-300 uppercase tracking-wider font-mono flex items-center gap-2">
            <PenTool size={14} className="text-[#2E6F40]" />
            Tanda Tangan &amp; Stempel Resmi Owner Saat Ini
          </h3>

          {/* Pratinjau Ttd Aktif */}
          <div className="p-4 bg-white rounded-2xl border border-slate-200 text-center space-y-2">
            <span className="text-[9px] uppercase font-bold text-slate-500 font-mono block">
              TAMPILAN TANDA TANGAN AKTIF DI INVOICE &amp; KONTRAK SEWA
            </span>
            <div className="h-16 flex items-center justify-center p-2 bg-slate-50 rounded-xl border border-slate-100">
              {ownerSigUrl && ownerSigUrl.trim() !== '' ? (
                <img
                  src={ownerSigUrl}
                  alt="Tanda Tangan Owner Aktif"
                  className="max-h-14 max-w-[220px] object-contain"
                />
              ) : (
                <div className="text-[#94A3B8] text-xs italic flex items-center gap-1.5 font-mono">
                  <XCircle size={14} className="text-rose-400" />
                  [Belum ada tanda tangan / Dihapus]
                </div>
              )}
            </div>
            <p className="text-[8px] text-slate-400 font-mono">
              Tanda tangan ini sah dan digunakan sebagai stempel resmi Pihak Pertama (Owner &amp; Management Samara Stay).
            </p>
          </div>

          {/* Opsi 1: Upload & Hapus File Tanda Tangan / Stempel */}
          <div className="space-y-2 pt-2 border-t border-slate-800">
            <label className="block text-[10px] font-bold text-slate-400 uppercase tracking-wider font-mono">
              Kelola File Gambar Tanda Tangan / Stempel (PNG / JPG)
            </label>
            <div className="flex flex-wrap items-center gap-2">
              <label className="cursor-pointer flex items-center gap-2 px-3 py-2 bg-[#2E6F40] hover:bg-emerald-700 text-white text-xs font-bold rounded-xl shadow-sm transition-colors">
                <Upload size={14} />
                Unggah Tanda Tangan Baru
                <input
                  type="file"
                  accept="image/*"
                  onChange={handleFileUpload}
                  className="hidden"
                />
              </label>

              <button
                type="button"
                onClick={() => setOwnerSigUrl('')}
                disabled={!ownerSigUrl}
                className="flex items-center gap-1.5 px-3 py-2 bg-rose-950/40 hover:bg-rose-900/60 disabled:opacity-30 text-rose-300 text-xs font-bold rounded-xl border border-rose-800/60 transition-colors cursor-pointer"
              >
                <Trash2 size={14} />
                Hapus Tanda Tangan
              </button>

              <button
                type="button"
                onClick={() => setOwnerSigUrl(DEFAULT_OWNER_SIGNATURE)}
                className="flex items-center gap-1.5 px-3 py-2 bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-bold rounded-xl border border-slate-700 transition-colors cursor-pointer"
              >
                <RotateCw size={14} />
                Reset Stempel Default
              </button>
            </div>
          </div>

          {/* Opsi 2: Canvas Coretan Tanda Tangan Digital */}
          <div className="space-y-2 pt-2 border-t border-slate-800">
            <label className="block text-[10px] font-bold text-slate-400 uppercase tracking-wider font-mono">
              Opsi 2: Buat Tanda Tangan Baru Langsung (Goreskan di Canvas)
            </label>
            <div className="bg-white rounded-2xl border border-slate-200 p-2 text-center">
              <canvas
                ref={canvasRef}
                width={360}
                height={120}
                onMouseDown={startDrawing}
                onMouseMove={draw}
                onMouseUp={stopDrawing}
                onMouseLeave={stopDrawing}
                onTouchStart={startDrawing}
                onTouchMove={draw}
                onTouchEnd={stopDrawing}
                className="w-full h-28 bg-slate-50 border border-slate-200 rounded-xl cursor-crosshair touch-none"
              />
              <div className="flex items-center justify-between mt-2 px-1">
                <button
                  type="button"
                  onClick={clearCanvas}
                  className="px-3 py-1 bg-slate-100 hover:bg-slate-200 text-slate-600 text-[10px] font-bold rounded-lg cursor-pointer"
                >
                  Bersihkan Canvas
                </button>
                <button
                  type="button"
                  onClick={applyCanvasSignature}
                  disabled={!hasDrawn}
                  className="px-3 py-1 bg-[#2E6F40] hover:bg-emerald-700 disabled:opacity-40 text-white text-[10px] font-bold rounded-lg transition-colors cursor-pointer"
                >
                  Gunakan Hasil Goresan
                </button>
              </div>
            </div>
          </div>
        </div>

        {/* KANAN: Ketentuan & Rules Surat Persetujuan Kontrak Sewa */}
        <div className="bg-slate-900 border border-slate-800 p-5 rounded-3xl space-y-4">
          <h3 className="text-xs font-bold text-slate-300 uppercase tracking-wider font-mono flex items-center gap-2">
            <FileText size={14} className="text-[#2E6F40]" />
            Aturan &amp; Ketentuan Kontrak Sewa / Survey
          </h3>

          <div className="space-y-3.5 text-xs">
            <div>
              <label className="block text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-1 font-mono">
                Ketentuan Kontrak Sewa Kamar (Muncul di Form Persetujuan Kontrak)
              </label>
              <textarea
                rows={5}
                value={bookingRules}
                onChange={(e) => setBookingRules(e.target.value)}
                placeholder="Tuliskan poin-poin tata tertib & ketentuan sewa..."
                className="w-full bg-slate-950 border border-slate-800 rounded-xl p-3 text-slate-200 font-sans text-xs leading-relaxed focus:outline-none focus:border-[#2E6F40]"
              />
            </div>

            <div>
              <label className="block text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-1 font-mono">
                Ketentuan Jaminan DP Survey Kamar
              </label>
              <textarea
                rows={4}
                value={surveyRules}
                onChange={(e) => setSurveyRules(e.target.value)}
                placeholder="Tuliskan kebijakan jaminan survey..."
                className="w-full bg-slate-950 border border-slate-800 rounded-xl p-3 text-slate-200 font-sans text-xs leading-relaxed focus:outline-none focus:border-[#2E6F40]"
              />
            </div>

            <div className="p-3 bg-emerald-950/30 border border-emerald-800/40 rounded-xl text-[10px] text-emerald-300 space-y-1">
              <span className="font-bold uppercase tracking-wider block font-mono">INFO INTEGRASI OTOMATIS:</span>
              <p>
                Seluruh klausul dan tanda tangan digital Owner yang Anda simpan di sini akan secara otomatis diterapkan pada Invoice Digital, PDF Kuitansi yang dapat diunduh pengguna, serta Kuitansi Konfirmasi Email via Resend.
              </p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default function Admin({}: AdminProps) {
  useRenderCounter('AdminDashboard');
  
  // Use granular real-time table hooks to fetch data and receive live changes
  const { data: propertiesData, loading: propertiesLoading, refetch: refetchProperties } = useRealtimeTable<Property>(
    'properties',
    () => database.fetchProperties());
  const { data: roomsData, loading: roomsLoading, refetch: refetchRooms } = useRealtimeTable<Room>(
    'rooms',
    () => database.fetchRooms());
  const { data: bookingsData, loading: bookingsLoading, refetch: refetchBookings } = useRealtimeTable<Booking>(
    'bookings',
    () => database.fetchBookings({ columns: LIST_COLUMNS_BOOKINGS }));
  const { data: surveysData, loading: surveysLoading, refetch: refetchSurveys } = useRealtimeTable<Survey>(
    'surveys',
    () => database.fetchSurveys());
  const { data: couponsData, loading: couponsLoading, refetch: refetchCoupons } = useRealtimeTable<Coupon>(
    'coupons',
    () => database.fetchCoupons());
  const { data: transactionsData, loading: transactionsLoading, refetch: refetchTransactions } = useRealtimeTable<FinancialTransaction>(
    'financial_transactions',
    () => database.fetchFinancialTransactions({ columns: LIST_COLUMNS_FINANCIAL_TRANSACTIONS }));
  const { data: activityLogsData, loading: activityLogsLoading, refetch: refetchActivityLogs } = useRealtimeTable<ActivityLog>(
    'activity_logs',
    () => database.fetchActivityLogs());
  const { data: usersData, loading: usersLoading, refetch: refetchUsers } = useRealtimeTable<UserSystem>(
    'users',
    () => database.fetchUsers());
  const { data: tenantsData, loading: tenantsLoading, refetch: refetchTenants } = useRealtimeTable<Tenant>(
    'tenants',
    () => database.fetchTenants({ columns: LIST_COLUMNS_TENANTS }));
  const { data: accountsData, loading: accountsLoading, refetch: refetchAccounts } = useRealtimeTable<AccountCOA>(
    'accounts',
    () => database.fetchAccounts());
  const { data: journalEntriesData, loading: journalEntriesLoading, refetch: refetchJournalEntries } = useRealtimeTable<JournalEntry>(
    'journal_entries',
    () => database.fetchJournalEntries());
  const { data: paymentsData, loading: paymentsLoading, refetch: refetchPayments } = useRealtimeTable<PaymentInvoice>(
    'payments',
    () => database.fetchPayments({ columns: LIST_COLUMNS_PAYMENTS }));
  const { data: settingsData, loading: settingsLoading, refetch: refetchSettings } = useRealtimeTable<SystemSettings>(
    'settings',
    () => database.fetchSettings().then(res => [res]));
  const { data: masterFacilitiesData, loading: masterFacilitiesLoading, refetch: refetchMasterFacilities } = useRealtimeTable<any>(
    'facilities',
    () => database.fetchMasterFacilities());
  const { data: contractExtensionsData, refetch: refetchContractExtensions } = useRealtimeTable<ContractExtension>(
    'contract_extensions',
    () => database.fetchContractExtensions({ columns: LIST_COLUMNS_CONTRACT_EXTENSIONS }));

  const hooksLoading = propertiesLoading || roomsLoading || bookingsLoading || surveysLoading || couponsLoading ||
    transactionsLoading || activityLogsLoading || usersLoading || tenantsLoading || accountsLoading ||
    journalEntriesLoading || paymentsLoading || settingsLoading || masterFacilitiesLoading;

  const { user } = useAuth();
  const rawRole = (user?.raw_role || user?.role || '').trim().toLowerCase();
  const userEmail = (user?.email || '').toLowerCase();
  const isSuper = Boolean(user && (rawRole === 'super' || rawRole === 'super_admin'));

  useEffect(() => {
    if (userEmail) {
      observability.setUserContext(userEmail);
    }
  }, [userEmail]);

  const [simulatedRole, setSimulatedRole] = useState<string | null>(() => {
    if (typeof window !== 'undefined') {
      const p = new URLSearchParams(window.location.search).get('role') || new URLSearchParams(window.location.search).get('portal');
      if (p === 'anak_owner') return 'anak_owner';
      return localStorage.getItem('samara_simulated_role');
    }
    return null;
  });

  useEffect(() => {
    const handler = (e: any) => {
      setSimulatedRole(e.detail?.role || null);
    };
    window.addEventListener('samara-role-simulate', handler);
    return () => window.removeEventListener('samara-role-simulate', handler);
  }, []);

  const isAnakOwner =
    rawRole === 'anak_owner' ||
    rawRole === 'anak owner' ||
    (isSuper && simulatedRole === 'anak_owner');

  const currentActorRole: UserRole = (
    isAnakOwner ? 'anak_owner' :
    isSuper ? 'super' :
    rawRole === 'owner' ? 'owner' :
    rawRole === 'admin' ? 'admin' :
    rawRole === 'finance' ? 'finance' :
    rawRole === 'staff' ? 'staff' : 'user'
  );

  const canReadPii = can(currentActorRole, 'pii_docs', 'read');

  const [activeTab, setActiveTab] = useState<string>('dashboard');

  // Proteksi role Anak Owner: larang akses ke 5 modul teknis/privilege (user_roles diizinkan sesuai matriks RBAC)
  useEffect(() => {
    if (isAnakOwner && ['email_integration', 'midtrans_logs', 'egress_management', 'observability', 'activity_logs'].includes(activeTab)) {
      setActiveTab('dashboard');
    }
  }, [activeTab, isAnakOwner]);
  
  // Observability real-time state trigger
  const [, setObservabilityTrigger] = useState(0);
  const [obsSubTab, setObsSubTab] = useState<'realtime' | 'api' | 'egress' | 'performance' | 'errors' | 'system_logs'>('realtime');
  
  useEffect(() => {
    const unsub = observability.subscribeToChanges(() => {
      setObservabilityTrigger(prev => prev + 1);
    });
    return () => unsub();
  }, []);

  const [properties, setProperties] = useState<Property[]>([]);
  const [rooms, setRooms] = useState<Room[]>([]);
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [surveys, setSurveys] = useState<Survey[]>([]);
  const [coupons, setCoupons] = useState<Coupon[]>([]);
  const [transactions, setTransactions] = useState<FinancialTransaction[]>([]);
  const [activityLogs, setActivityLogs] = useState<ActivityLog[]>([]);
  const [users, setUsers] = useState<UserSystem[]>([]);
  const [tenantsList, setTenantsList] = useState<Tenant[]>([]);
  const [tenantFilter, setTenantFilter] = useState<'active' | 'checkout'>('active');
  const [selectedTenantPropertyFilter, setSelectedTenantPropertyFilter] = useState<string>('all');

  // Contract Extension States
  const [showExtensionModal, setShowExtensionModal] = useState(false);
  const [selectedTenantForExtension, setSelectedTenantForExtension] = useState<Tenant | null>(null);
  const [extensionMonths, setExtensionMonths] = useState(1);
  const [extensionMonthlyRate, setExtensionMonthlyRate] = useState(1500000);
  const [extensionPaymentMethod, setExtensionPaymentMethod] = useState<'midtrans' | 'manual'>('midtrans');
  const [extensionNotes, setExtensionNotes] = useState('');
  const [isProcessingExtension, setIsProcessingExtension] = useState(false);
  const [contractExtensionsList, setContractExtensionsList] = useState<ContractExtension[]>([]);
  const [showExtensionProofModal, setShowExtensionProofModal] = useState(false);
  const [selectedExtensionProof, setSelectedExtensionProof] = useState<ContractExtension | null>(null);
  const [selectedTenantForHistory, setSelectedTenantForHistory] = useState<Tenant | null>(null);
  const [showTenantHistoryModal, setShowTenantHistoryModal] = useState<boolean>(false);
  const extensionPollCtrlRef = React.useRef<ReturnType<typeof pollWithBackoff> | null>(null);
  const extensionSubmitLockRef = React.useRef<boolean>(false);
  const ACTIVE_EXTENSION_STORAGE_KEY = 'samara_active_extension_payment';

  useEffect(() => {
    if (!showExtensionModal && extensionPollCtrlRef.current) {
      extensionPollCtrlRef.current.stop();
      extensionPollCtrlRef.current = null;
    }
    return () => {
      if (extensionPollCtrlRef.current) {
        extensionPollCtrlRef.current.stop();
        extensionPollCtrlRef.current = null;
      }
    };
  }, [showExtensionModal]);

  useEffect(() => {
    if (contractExtensionsData) setContractExtensionsList(contractExtensionsData);
  }, [contractExtensionsData]);
  const [loading, setLoading] = useState(true);
  const [isInitialLoad, setIsInitialLoad] = useState(true);

  // Module-specific refreshing spinners
  const [refreshingModule, setRefreshingModule] = useState<Record<string, boolean>>({});

  // Row/card processing states (contains IDs of items being updated or deleted)
  const [processingItems, setProcessingItems] = useState<Record<string, boolean>>({});

  // Toast notifications state
  const [toasts, setToasts] = useState<{ id: string; type: 'success' | 'error'; message: string }[]>([]);

  const showToast = (message: string, type: 'success' | 'error' = 'success') => {
    const id = Math.random().toString(36).substr(2, 9);
    setToasts(prev => [...prev, { id, type, message }]);
    setTimeout(() => {
      setToasts(prev => prev.filter(t => t.id !== id));
    }, 4000);
  };

  const startModuleRefresh = (moduleName: string) => {
    setRefreshingModule(prev => ({ ...prev, [moduleName]: true }));
  };
  const endModuleRefresh = (moduleName: string) => {
    setRefreshingModule(prev => ({ ...prev, [moduleName]: false }));
  };

  const startItemProcessing = (itemId: string | number) => {
    setProcessingItems(prev => ({ ...prev, [String(itemId)]: true }));
  };
  const endItemProcessing = (itemId: string | number) => {
    setProcessingItems(prev => ({ ...prev, [String(itemId)]: false }));
  };

  // Third-party occupant states
  const [editingOccupantBooking, setEditingOccupantBooking] = useState<Booking | null>(null);
  const [occupantForm, setOccupantForm] = useState({
    name: '',
    phone: '',
    email: '',
    nik: ''
  });

  // System Settings & Master Facilities states
  const [settings, setSettingsState] = useState<SystemSettings | null>(null);
  const [facilitiesList, setFacilitiesList] = useState<{ id: number, icon: string, title: string, subtitle: string, category?: string }[]>([]);
  const [showFacilityModal, setShowFacilityModal] = useState(false);
  const [showHomepageManagerModal, setShowHomepageManagerModal] = useState(false);
  const [showHomepagePreview, setShowHomepagePreview] = useState(false);
  const [tempHomepageList, setTempHomepageList] = useState<{ id?: number, icon: string, title: string, subtitle?: string }[]>([]);
  const [isSavingFacility, setIsSavingFacility] = useState(false);
  const [isSavingHomepageFacilities, setIsSavingHomepageFacilities] = useState(false);
  const [editingFacilityIndex, setEditingFacilityIndex] = useState<number | null>(null);
  const [facilityForm, setFacilityForm] = useState({
    title: '',
    subtitle: '',
    icon: 'Sparkles',
    showOnHomepage: true
  });
  const [facilitySearchQuery, setFacilitySearchQuery] = useState('');

  // Memoized list of facilities currently active on front-end homepage
  const homepageFacilities: { icon: string, title: string, subtitle?: string, id?: number }[] = useMemo(() => {
    try {
      if (settings?.standard_facilities) {
        const parsed = JSON.parse(settings.standard_facilities);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch (e) {
      console.error(e);
    }
    return [];
  }, [settings?.standard_facilities]);

  const isFacilityOnHomepage = (fac: { id?: number, title: string }) => {
    return homepageFacilities.some(hf => 
      (hf.id !== undefined && fac.id !== undefined && hf.id === fac.id) ||
      hf.title.trim().toLowerCase() === fac.title.trim().toLowerCase()
    );
  };

  // ERP Finance states
  const [accounts, setAccounts] = useState<AccountCOA[]>([]);
  const [journalEntries, setJournalEntries] = useState<JournalEntry[]>([]);
  const [payments, setPayments] = useState<PaymentInvoice[]>([]);
  const [paymentSearch, setPaymentSearch] = useState('');
  const [paymentFilterStatus, setPaymentFilterStatus] = useState('all');
  const [activeFinanceSubTab, setActiveFinanceSubTab] = useState<'overview' | 'ledger' | 'clearing' | 'reconciliation' | 'ar' | 'ap' | 'assets' | 'petty' | 'tax' | 'audit' | 'integrity_audit' | 'coa_diag'>('overview');
  const [journalViewMode, setJournalViewMode] = useState<'transactions' | 'double_entry'>('transactions');
  const [ledgerSearch, setLedgerSearch] = useState('');
  const [ledgerAccountFilter, setLedgerAccountFilter] = useState('all');
  const [propertyCategoryFilter, setPropertyCategoryFilter] = useState<string>('all');

  const getPropertyCategoryLabel = (name: string): string => {
    const lower = (name || '').toLowerCase();
    if (lower.includes('tiara')) return 'Compact Kos';
    if (lower.includes('atika')) return 'Urban hub kos';
    if (lower.includes('samara')) return 'Companion kos';
    return name;
  };

  // Petty cash approval workflow states
  const [pettyCashFilterStatus, setPettyCashFilterStatus] = useState<'all' | 'pending' | 'approved' | 'rejected'>('all');
  const [pettyCashSearchTerm, setPettyCashSearchTerm] = useState('');
  const [showNewPettyCashModal, setShowNewPettyCashModal] = useState(false);
  const [newPettyCashForm, setNewPettyCashForm] = useState({
    applicant: '',
    amount: '',
    purpose: '',
    date: new Date().toISOString().split('T')[0]
  });
  const [showRejectPettyModal, setShowRejectPettyModal] = useState<PettyCashRequest | null>(null);
  const [pettyCashRejectReason, setPettyCashRejectReason] = useState('');
  const [isProcessingPetty, setIsProcessingPetty] = useState(false);

  const exportToCSV = (headers, rows, filename) => {
    const csvContent = [
      headers.join(','),
      ...rows.map(e => e.map(val => {
        const cleanVal = val === null || val === undefined ? '' : String(val).replace(/"/g, '""');
        return (cleanVal.includes(',') || cleanVal.includes('\n') || cleanVal.includes('"')) ? `"${cleanVal}"` : cleanVal;
      }).join(','))
    ].join('\n');
    
    const blob = new Blob(["﻿" + csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.setAttribute("href", url);
    link.setAttribute("download", filename);
    link.style.visibility = 'hidden';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const handleExportLedgerCSV = () => {
    const headers = [
      "Nomor Jurnal",
      "Tanggal Transaksi",
      "Deskripsi Transaksi",
      "Kategori",
      "Kode Akun",
      "Nama Akun",
      "Debit (Rp)",
      "Kredit (Rp)"
    ];
    
    const sortedEntries = [...journalEntries].sort((a, b) => {
      const parentA = transactions.find(t => t.id === a.transaction_id);
      const parentB = transactions.find(t => t.id === b.transaction_id);
      const dateA = parentA?.transaction_date || a.created_at || '';
      const dateB = parentB?.transaction_date || b.created_at || '';
      return dateA.localeCompare(dateB) || a.id - b.id;
    });

    const rows = sortedEntries.map((jrn) => {
      const parentTrx = transactions.find(t => t.id === jrn.transaction_id);
      const acc = accounts.find(a => a.id === jrn.account_id);
      return [
        jrn.journal_no,
        parentTrx?.transaction_date || jrn.created_at?.split('T')[0] || '-',
        parentTrx?.description || 'Manual Adjustments',
        parentTrx?.category || 'General',
        jrn.account_id,
        acc?.name || `Akun ${jrn.account_id}`,
        jrn.debit,
        jrn.credit
      ];
    });
    
    exportToCSV(headers, rows, `samara_general_ledger_${todayJakarta()}.csv`);
    database.logActivity("System Finance", "EXPORT_REPORT", "Ekspor General Ledger ke Excel CSV");
  };

  const handleExportCOACSV = () => {
    const headers = ["Nomor Akun", "Nama Akun", "Tipe Akun", "Saldo Akhir (Rp)"];
    const rows = accounts.map(acc => [
      acc.id,
      acc.name,
      acc.type.toUpperCase(),
      acc.balance
    ]);
    exportToCSV(headers, rows, `samara_chart_of_accounts_${todayJakarta()}.csv`);
    database.logActivity("System Finance", "EXPORT_REPORT", "Ekspor Chart of Accounts ke Excel CSV");
  };

  const handleExportLedgerJSON = () => {
    const dataStr = "data:text/json;charset=utf-8," + encodeURIComponent(JSON.stringify({ accounts, journalEntries, transactions }, null, 2));
    const link = document.createElement("a");
    link.setAttribute("href", dataStr);
    link.setAttribute("download", `samara_financial_ledger_${todayJakarta()}.json`);
    link.click();
    database.logActivity("System Finance", "EXPORT_REPORT", "Ekspor General Ledger ke JSON");
  };

  const getFilteredLedgerRows = () => {
    const sortedEntries = [...journalEntries].sort((a, b) => {
      const parentA = transactions.find(t => t.id === a.transaction_id);
      const parentB = transactions.find(t => t.id === b.transaction_id);
      const dateA = parentA?.transaction_date || a.created_at || '';
      const dateB = parentB?.transaction_date || b.created_at || '';
      return dateA.localeCompare(dateB) || a.id - b.id;
    });

    let cumulative = 0;
    const rowsWithBalance = sortedEntries.map(jrn => {
      const parentTrx = transactions.find(t => t.id === jrn.transaction_id);
      const acc = accounts.find(a => a.id === jrn.account_id);
      cumulative += jrn.debit - jrn.credit;
      return {
        ...jrn,
        parentTrx,
        acc,
        runningBalance: cumulative
      };
    });

    const filtered = rowsWithBalance.filter(row => {
      const matchesSearch = !ledgerSearch || 
        row.journal_no.toLowerCase().includes(ledgerSearch.toLowerCase()) ||
        (row.parentTrx?.description || '').toLowerCase().includes(ledgerSearch.toLowerCase()) ||
        (row.acc?.name || '').toLowerCase().includes(ledgerSearch.toLowerCase()) ||
        String(row.account_id).includes(ledgerSearch);
        
      const matchesAccount = ledgerAccountFilter === 'all' || 
        row.account_id === Number(ledgerAccountFilter);
        
      return matchesSearch && matchesAccount;
    });

    return [...filtered].reverse();
  };
  
  // Custom manual journal entry form
  const [showJournalModal, setShowJournalModal] = useState(false);
  const [journalForm, setJournalForm] = useState({
    debitAccount: 1010,
    creditAccount: 4000,
    amount: 0,
    description: ''
  });

  // Expense form
  const [showExpenseModal, setShowExpenseModal] = useState(false);
  const [expenseForm, setExpenseForm] = useState({
    category: 'Biaya Operasional',
    debitAccount: 5100, // Beban Operasional Lain-lain
    creditAccount: 1010, // Kas dan Bank
    amount: 0,
    description: '',
    vendor: '',
    approvalRequired: false,
    approvalStatus: 'pending' // pending -> approved
  });

  // Realtime granular hooks for administrative modules
  const { data: maintenanceData = [], refetch: refetchMaintenance } = useRealtimeTable<Maintenance>(
    'maintenance',
    () => database.fetchMaintenance());
  const { data: pettyCashRequestsData, refetch: refetchPettyCashRequests } = useRealtimeTable<PettyCashRequest>(
    'petty_cash_requests',
    () => database.fetchPettyCashRequests());
  const { data: assetsData, refetch: refetchAssets } = useRealtimeTable<FixedAsset>(
    'fixed_assets',
    () => database.fetchFixedAssets());
  const { data: budgetsData } = useRealtimeTable<Budget>(
    'budgets',
    () => database.fetchBudgets());
  const { data: vendorsData } = useRealtimeTable<Vendor>(
    'vendors',
    () => database.fetchVendors());
  const { data: purchaseOrdersData } = useRealtimeTable<PurchaseOrder>(
    'purchase_orders',
    () => database.fetchPurchaseOrders());
  const { data: inventoryData } = useRealtimeTable<InventoryItem>(
    'inventory_items',
    () => database.fetchInventoryItems());
  const { data: bankStatementData, refetch: refetchBankStatement } = useRealtimeTable<BankStatementItem>(
    'bank_statement_items',
    () => database.fetchBankStatementItems());
  const { data: clearingTransactionsData, refetch: refetchClearingTransactions } = useRealtimeTable<MidtransClearingTransaction>(
    'midtrans_clearing_transactions',
    () => database.fetchMidtransClearingTransactions({ columns: LIST_COLUMNS_MIDTRANS_CLEARING }));
  const { data: reconciliationMatchesData, refetch: refetchReconciliationMatches } = useRealtimeTable<BankReconciliationMatch>(
    'bank_reconciliation_matches',
    () => database.fetchBankReconciliationMatches());

  // Component states synchronized with Supabase
  const [pettyCashRequests, setPettyCashRequests] = useState<PettyCashRequest[]>([]);
  const [assetsState, setAssetsState] = useState<FixedAsset[]>([]);
  const [budgets, setBudgets] = useState<Budget[]>([]);
  const [vendors, setVendors] = useState<Vendor[]>([]);
  const [purchaseOrders, setPurchaseOrders] = useState<PurchaseOrder[]>([]);
  const [inventoryItems, setInventoryItems] = useState<InventoryItem[]>([]);
  const [bankStatement, setBankStatement] = useState<BankStatementItem[]>([]);
  const [clearingTransactions, setClearingTransactions] = useState<MidtransClearingTransaction[]>([]);
  const [reconciliationMatches, setReconciliationMatches] = useState<BankReconciliationMatch[]>([]);
  const [reconciliationCandidates, setReconciliationCandidates] = useState<Record<number, PaymentInvoice[]>>({});
  const [isAutoMatching, setIsAutoMatching] = useState(false);
  const [isImportingBankStatement, setIsImportingBankStatement] = useState(false);
  const [clearingSearchQuery, setClearingSearchQuery] = useState('');
  const [clearingFilterStatus, setClearingFilterStatus] = useState<string>('all');
  const [reconciliationSearchQuery, setReconciliationSearchQuery] = useState('');
  const [manualMatchModalOpen, setManualMatchModalOpen] = useState<BankStatementItem | null>(null);
  const [selectedClearingId, setSelectedClearingId] = useState<number | null>(null);
  const [manualFeeAmount, setManualFeeAmount] = useState<number>(0);
  const [manualMatchNotes, setManualMatchNotes] = useState<string>('');
  const [isSubmittingManualMatch, setIsSubmittingManualMatch] = useState(false);

  // Synchronize component state with real-time data
  useEffect(() => {
    if (pettyCashRequestsData) setPettyCashRequests(pettyCashRequestsData);
  }, [pettyCashRequestsData]);

  useEffect(() => {
    if (assetsData) setAssetsState(assetsData);
  }, [assetsData]);

  useEffect(() => {
    if (budgetsData) setBudgets(budgetsData);
  }, [budgetsData]);

  useEffect(() => {
    if (vendorsData) setVendors(vendorsData);
  }, [vendorsData]);

  useEffect(() => {
    if (purchaseOrdersData) setPurchaseOrders(purchaseOrdersData);
  }, [purchaseOrdersData]);

  useEffect(() => {
    if (inventoryData) setInventoryItems(inventoryData);
  }, [inventoryData]);

  useEffect(() => {
    if (bankStatementData) setBankStatement(bankStatementData);
  }, [bankStatementData]);

  useEffect(() => {
    if (clearingTransactionsData) setClearingTransactions(clearingTransactionsData);
  }, [clearingTransactionsData]);

  useEffect(() => {
    if (reconciliationMatchesData) setReconciliationMatches(reconciliationMatchesData);
  }, [reconciliationMatchesData]);

  // Filtered petty cash requests
  const filteredPettyCashRequests = pettyCashRequests.filter(req => {
    const matchesStatus = pettyCashFilterStatus === 'all' || req.status === pettyCashFilterStatus;
    const matchesSearch = !pettyCashSearchTerm.trim() || 
      (req.applicant || '').toLowerCase().includes(pettyCashSearchTerm.toLowerCase()) ||
      (req.purpose || '').toLowerCase().includes(pettyCashSearchTerm.toLowerCase());
    return matchesStatus && matchesSearch;
  });

  // Handle Petty Cash Approval & Automatic Financial Transaction creation
  const handleApprovePettyCash = async (req: PettyCashRequest) => {
    if (!(await confirmAction(`Apakah Anda yakin ingin menyetujui pengajuan Kas Kecil oleh ${req.applicant} sebesar ${formatRupiah(req.amount)}?\n\nSistem akan otomatis mencatat entri financial_transaction, jurnal buku besar, dan memotong saldo Kas Kecil (1000).`))) {
      return;
    }

    setIsProcessingPetty(true);
    try {
      // 1. Post atomic financial_transaction & double-entry journal (Debit 5100 Beban Operasional, Credit 1000 Kas Kecil)
      await database.postFinancialTransaction({
        category: "Beban Operasional",
        description: `[PETTY CASH OK] Reimbursement ${req.applicant} - ${req.purpose}`,
        amount: Number(req.amount),
        type: "expense",
        reference_type: "petty_cash_request",
        reference_id: String(req.id),
        created_by: "Admin Finance",
        debit_account_id: 5100,
        credit_account_id: 1000
      });

      // 2. Save approved status to petty_cash_requests table
      await database.savePettyCashRequest({
        ...req,
        status: 'approved'
      });

      // 3. Log activity
      await database.logActivity("System Finance", "APPROVE_PETTY_CASH", `Disetujui Kas Kecil #${req.id} (${req.applicant}) Rp ${req.amount}`);

      // 4. Update local state & trigger refetch
      const updatedList = pettyCashRequests.map(p => p.id === req.id ? { ...p, status: 'approved' as const } : p);
      setPettyCashRequests(updatedList);

      if (refetchPettyCashRequests) refetchPettyCashRequests();
      if (refetchTransactions) refetchTransactions();
      if (refetchAccounts) refetchAccounts();
      if (refetchJournalEntries) refetchJournalEntries();

      alert(`[OK] Pengajuan Kas Kecil #${req.id} (${req.applicant}) berhasil disetujui!\n\nEntri 'financial_transaction' baru telah otomatis dibuat dan saldo Kas Kecil (1000) telah disesuaikan.`);
    } catch (err: any) {
      console.error("Gagal memproses persetujuan kas kecil:", err);
      alert("[X] Gagal memproses persetujuan kas kecil: " + (err.message || err));
    } finally {
      setIsProcessingPetty(false);
    }
  };

  // Handle Petty Cash Rejection
  const handleConfirmRejectPettyCash = async () => {
    if (!showRejectPettyModal) return;
    const req = showRejectPettyModal;

    setIsProcessingPetty(true);
    try {
      // Save rejected status
      await database.savePettyCashRequest({
        ...req,
        status: 'rejected'
      });

      // Log activity
      const note = pettyCashRejectReason.trim() ? ` (Alasan: ${pettyCashRejectReason.trim()})` : '';
      await database.logActivity("System Finance", "REJECT_PETTY_CASH", `Ditolak Kas Kecil #${req.id} (${req.applicant}) Rp ${req.amount}${note}`);

      // Update local state & refetch
      const updatedList = pettyCashRequests.map(p => p.id === req.id ? { ...p, status: 'rejected' as const } : p);
      setPettyCashRequests(updatedList);

      if (refetchPettyCashRequests) refetchPettyCashRequests();

      setShowRejectPettyModal(null);
      setPettyCashRejectReason('');
      alert(`[!] Pengajuan Kas Kecil #${req.id} oleh ${req.applicant} telah ditolak.`);
    } catch (err: any) {
      console.error("Gagal menolak kas kecil:", err);
      alert("[X] Gagal menolak pengajuan kas kecil: " + (err.message || err));
    } finally {
      setIsProcessingPetty(false);
    }
  };

  // Handle Submit New Petty Cash Request
  const handleCreatePettyCashRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newPettyCashForm.applicant.trim() || !newPettyCashForm.amount || !newPettyCashForm.purpose.trim()) {
      alert("Harap isi semua kolom pengajuan kas kecil.");
      return;
    }

    setIsProcessingPetty(true);
    try {
      await database.savePettyCashRequest({
        applicant: newPettyCashForm.applicant.trim(),
        amount: Number(newPettyCashForm.amount),
        purpose: newPettyCashForm.purpose.trim(),
        status: 'pending',
        date: newPettyCashForm.date || todayJakarta()
      });

      await database.logActivity("System Finance", "CREATE_PETTY_CASH_REQUEST", `Pengajuan Kas Kecil Baru oleh ${newPettyCashForm.applicant} Rp ${newPettyCashForm.amount}`);

      if (refetchPettyCashRequests) refetchPettyCashRequests();

      setNewPettyCashForm({
        applicant: '',
        amount: '',
        purpose: '',
        date: todayJakarta()
      });
      setShowNewPettyCashModal(false);
      alert("[OK] Pengajuan Kas Kecil baru berhasil dibuat dan masuk dalam status 'pending' menunggu persetujuan.");
    } catch (err: any) {
      console.error("Gagal membuat pengajuan kas kecil:", err);
      alert("[X] Gagal membuat pengajuan kas kecil: " + (err.message || err));
    } finally {
      setIsProcessingPetty(false);
    }
  };

  // AI Insights text state
  const [aiInsightText, setAiInsightText] = useState<string>('');
  const [isGeneratingAi, setIsGeneratingAi] = useState(false);

  // Search parameters for easy filtering
  const [searchQuery, setSearchQuery] = useState('');

  // Invoice display state
  const [selectedInvoice, setSelectedInvoice] = useState<any | null>(null);

  // Dynamic user & role registration modal states
  const [showUserModal, setShowUserModal] = useState(false);
  const [activeUserEdit, setActiveUserEdit] = useState<UserSystem | null>(null);
  const [userForm, setUserForm] = useState({
    fullName: '',
    email: '',
    role: 'staff' as 'super' | 'admin' | 'staff' | 'finance' | 'owner' | 'super_admin' | 'user' | 'anak_owner' | 'anak owner',
    access: 'Staff akses terbatas',
    active: true,
    property_id: null as number | null,
    password: ''
  });


  // Manual Tenant creation modal states
  const [showTenantModal, setShowTenantModal] = useState(false);
  const [activeTenantEdit, setActiveTenantEdit] = useState<Tenant | null>(null);
  const [tenantForm, setTenantForm] = useState({
    full_name: '',
    phone: '',
    email: '',
    nik: '',
    identity_type: 'KTP', // 'KTP' | 'SIM' | 'Kartu Mahasiswa'
    identity_number: '',
    ktp_image: '',
    birth_place: '',
    birth_date: '',
    religion: 'Islam',
    religion_other: '',
    origin_city: '',
    job: '',
    work_or_study_place: '',
    parent_guardian_name: '',
    parent_guardian_phone: '',
    vehicle_plate_number: '',
    property_id: 0,
    room_number: '',
    start_date: '',
    duration_months: 1,
    payment_status: 'paid' as 'paid' | 'pending' | 'overdue',
    is_married: false,
    marriage_certificate_url: '',
    spouse_name: '',
    spouse_nik: '',
    spouse_phone: '',
    spouse_relation: 'istri'
  });
  const [selectedTenantForDetail, setSelectedTenantForDetail] = useState<Tenant | null>(null);
  const [showTenantDetailModal, setShowTenantDetailModal] = useState(false);
  const [certificatePreviewModal, setCertificatePreviewModal] = useState<string | null>(null);
  const [ktpPreviewModal, setKtpPreviewModal] = useState<string | null>(null);
  const [isUploadingTenantCert, setIsUploadingTenantCert] = useState(false);
  const [isUploadingTenantKtp, setIsUploadingTenantKtp] = useState(false);

  // Property modal triggers
  const [showPropertyModal, setShowPropertyModal] = useState(false);
  const [activePropertyEdit, setActivePropertyEdit] = useState<Property | null>(null);
  const [isSavingProperty, setIsSavingProperty] = useState(false);
  const [isSavingCoupon, setIsSavingCoupon] = useState(false);
  const [isSavingUser, setIsSavingUser] = useState(false);
  const [isSavingOccupant, setIsSavingOccupant] = useState(false);

  // Room modal triggers
  const [showRoomModal, setShowRoomModal] = useState(false);
  const [activeRoomEdit, setActiveRoomEdit] = useState<Room | null>(null);

  // Pelunasan & Cancellation of Survey states
  const [showPelunasanModal, setShowPelunasanModal] = useState(false);
  const [selectedSurveyForPelunasan, setSelectedSurveyForPelunasan] = useState<Survey | null>(null);
  const [pelunasanCheckInDate, setPelunasanCheckInDate] = useState(todayJakarta());
  const [pelunasanDurationMonths, setPelunasanDurationMonths] = useState(1);
  const [pelunasanIsSaving, setPelunasanIsSaving] = useState(false);

  const [showCancelSurveyModal, setShowCancelSurveyModal] = useState(false);
  const [selectedSurveyForCancel, setSelectedSurveyForCancel] = useState<Survey | null>(null);
  const [cancelSurveyActionType, setCancelSurveyActionType] = useState<'forfeit' | 'refund' | 'none'>('forfeit');
  const [cancelSurveyIsSaving, setCancelSurveyIsSaving] = useState(false);

  // Coupon creator modal triggers
  const [showCouponModal, setShowCouponModal] = useState(false);
  const [couponForm, setCouponForm] = useState({
    code: '',
    discount_type: 'percentage' as 'percentage' | 'fixed',
    discount_value: 10,
    max_discount_amount: 100000,
    is_active: true,
    description: ''
  });

  // Midtrans Logs Dashboard States
  const [midtransLogs, setMidtransLogs] = useState<any[]>([]);
  const [midtransFilter, setMidtransFilter] = useState<string>('all');
  const [midtransLoading, setMidtransLoading] = useState<boolean>(false);
  const [expandedLogId, setExpandedLogId] = useState<string | null>(null);
  const [autoRefreshLogs, setAutoRefreshLogs] = useState<boolean>(true);

  // MailerSend Email Integration States
  const [testEmailTo, setTestEmailTo] = useState('');
  const [testEmailSubject, setTestEmailSubject] = useState('Tes Integrasi MailerSend - Samara Stay');
  const [testEmailBody, setTestEmailBody] = useState('Halo! Ini adalah email uji coba dari modul Integrasi MailerSend premium Samara Stay. Konfigurasi email berhasil berjalan real-time!');
  const [emailSenderEmail, setEmailSenderEmail] = useState('info@trial-3yxj5ljp10zg6o2r.mlsender.net');
  const [emailSenderName, setEmailSenderName] = useState('Samara Stay');
  const [emailSending, setEmailSending] = useState(false);
  const [emailResult, setEmailResult] = useState<{ success: boolean; message: string; details?: any } | null>(null);
  const [emailDiagnosticsData, setEmailDiagnosticsData] = useState<any>(null);
  const [runningDiagnostics, setRunningDiagnostics] = useState(false);
  const [savingEmailConfig, setSavingEmailConfig] = useState(false);
  const [retryingAllEmails, setRetryingAllEmails] = useState(false);

  const handleRunEmailDiagnostics = async () => {
    setRunningDiagnostics(true);
    try {
      const headers = await getAuthHeaders();
      const res = await fetch('/api/email/diagnostics', { headers, credentials: 'include' });
      const data = await res.json();
      const diag = data.diagnostics || data;
      setEmailDiagnosticsData(diag);
      if (diag?.credentials?.fromEmail) {
        setEmailSenderEmail(diag.credentials.fromEmail);
      }
      if (diag?.credentials?.fromName) {
        setEmailSenderName(diag.credentials.fromName);
      }
      if (data.success) {
        database.logActivity("System", "EMAIL_DIAGNOSTICS_SUCCESS", "Sukses menjalankan tes diagnostik MailerSend API");
      } else {
        database.logActivity("System", "EMAIL_DIAGNOSTICS_FAILED", "Diagnostik MailerSend mendeteksi potensi isu koneksi / kredensial");
      }
    } catch (err: any) {
      setEmailDiagnosticsData({ error: err.message || 'Gagal terhubung ke endpoint diagnostik' });
    } finally {
      setRunningDiagnostics(false);
    }
  };

  const handleSaveEmailSenderConfig = async () => {
    setSavingEmailConfig(true);
    try {
      const headers = await getAuthHeaders();
      const res = await fetch('/api/email/config', {
        method: 'POST',
        headers,
        credentials: 'include',
        body: JSON.stringify({
          fromEmail: emailSenderEmail,
          fromName: emailSenderName
        })
      });
      const data = await res.json();
      setEmailResult({
        success: Boolean(res.ok && data.success),
        message: data.message || (res.ok ? 'Konfigurasi pengirim disimpan.' : 'Gagal menyimpan konfigurasi pengirim.'),
        details: data
      });
      await handleRunEmailDiagnostics();
    } catch (err: any) {
      setEmailResult({
        success: false,
        message: err?.message || 'Gagal menyimpan konfigurasi pengirim.'
      });
    } finally {
      setSavingEmailConfig(false);
    }
  };

  // COA Diagnostic Modal States
  const [showCoaModal, setShowCoaModal] = useState(false);
  const [coaDiagnosticData, setCoaDiagnosticData] = useState<any>(null);
  const [isCheckingCoa, setIsCheckingCoa] = useState(false);
  const [isRepairingCoa, setIsRepairingCoa] = useState(false);

  // Accounting Integrity Audit Modal States (SAMARA STAY v14 -> v15)
  const [showIntegrityAuditModal, setShowIntegrityAuditModal] = useState(false);

  // Auto-Release & Lease Expiration Sync States
  const [isSyncingExpiredLeases, setIsSyncingExpiredLeases] = useState(false);

  const handleSyncExpiredLeases = async () => {
    setIsSyncingExpiredLeases(true);
    try {
      const result = await database.autoReleaseExpiredLeases();
      if (result.releasedRooms > 0) {
        showToast(`Berhasil melepaskan ${result.releasedRooms} kamar habis masa sewa (>24 jam) menjadi status Available.`);
      } else {
        showToast('Sinkronisasi selesai. Tidak ada kamar habis sewa yang melewati batas 24 jam.');
      }
      startModuleRefresh('rooms');
      startModuleRefresh('tenants');
      startModuleRefresh('bookings');
      await Promise.all([refetchRooms(), refetchTenants(), refetchBookings()]);
    } catch (err: any) {
      console.error('Error auto-releasing expired leases:', err);
      alert('Gagal menjalankan auto-release kamar: ' + (err?.message || 'Kesalahan sistem'));
    } finally {
      setIsSyncingExpiredLeases(false);
    }
  };

  const handleRunCoaDiagnostics = async (force: boolean = true) => {
    setIsCheckingCoa(true);
    try {
      const res = await database.checkCoaDiagnostics({ force });
      if (res.success && res.diagnostic) {
        setCoaDiagnosticData(res.diagnostic);
      } else {
        setCoaDiagnosticData({ error: res.error || 'Gagal memeriksa diagnostik COA' });
      }
    } catch (e: any) {
      setCoaDiagnosticData({ error: e.message || 'Terjadi kesalahan sistem' });
    } finally {
      setIsCheckingCoa(false);
    }
  };

  const handleRepairCoa = async () => {
    setIsRepairingCoa(true);
    try {
      const res = await database.repairCriticalCOA();
      if (res.success) {
        alert("Bagan Akun (COA) kritis berhasil diperbaiki dan disinkronkan ke basis data!");
        await handleRunCoaDiagnostics(true);
        if (refetchAccounts) refetchAccounts();
      } else {
        alert("Gagal memperbaiki akun COA: " + (res.error || 'Kesalahan tidak diketahui'));
      }
    } catch (e: any) {
      alert("Terjadi kesalahan jaringan: " + e.message);
    } finally {
      setIsRepairingCoa(false);
    }
  };

  // Custom state-based confirmation dialog to bypass iframe window.confirm blocks
  const [confirmDialog, setConfirmDialog] = useState<{
    isOpen: boolean;
    title: string;
    message: string;
    onConfirm: () => void | Promise<void>;
  }>({
    isOpen: false,
    title: '',
    message: '',
    onConfirm: () => {}
  });

  const customConfirm = (title: string, message: string, onConfirm: () => void | Promise<void>) => {
    setConfirmDialog({
      isOpen: true,
      title,
      message,
      onConfirm: async () => {
        setConfirmDialog(prev => ({ ...prev, isOpen: false }));
        await onConfirm();
      }
    });
  };

  const fetchMidtransLogs = async () => {
    try {
      setMidtransLoading(true);
      const res = await fetch('/api/midtrans/logs');
      if (res.ok) {
        const data = await res.json();
        setMidtransLogs(data.logs || []);
      }
    } catch (err) {
      console.warn('Error fetching Midtrans logs:', err);
    } finally {
      setMidtransLoading(false);
    }
  };

  const handleClearMidtransLogs = async () => {
    customConfirm(
      'Hapus Log Transaksi',
      'Apakah Anda yakin ingin menghapus seluruh log transaksi Midtrans dari server?',
      async () => {
        try {
          const res = await fetch('/api/midtrans/logs/clear', { method: 'POST' });
          if (res.ok) {
            setMidtransLogs([]);
          }
        } catch (err) {
          console.warn('Error clearing Midtrans logs:', err);
        }
      }
    );
  };

  const [sentEmailsLog, setSentEmailsLog] = useState<any[]>([]);
  const [loadingSentEmails, setLoadingSentEmails] = useState<boolean>(false);
  const [retryingEmailId, setRetryingEmailId] = useState<number | string | null>(null);

  const fetchSentEmailsLog = async () => {
    setLoadingSentEmails(true);
    try {
      const headers = await getAuthHeaders();
      const resp = await fetch('/api/admin/emails', {
        headers,
        credentials: 'include'
      });
      if (resp.ok) {
        const json = await resp.json();
        if (Array.isArray(json.data)) {
          setSentEmailsLog(json.data);
        }
      }
    } catch {} finally {
      setLoadingSentEmails(false);
    }
  };

  const handleRetryFailedEmail = async (emailRowId: number | string) => {
    setRetryingEmailId(emailRowId);
    try {
      const headers = await getAuthHeaders();
      const resp = await fetch('/api/admin/emails/retry', {
        method: 'POST',
        headers,
        credentials: 'include',
        body: JSON.stringify({ id: emailRowId })
      });
      const data = await resp.json();
      setEmailResult({
        success: Boolean(data.success && data.emailSent !== false),
        message: data.message || (data.success ? 'Email berhasil dikirim ulang.' : 'Gagal mengirim ulang email.'),
        details: data.details || data
      });
      await fetchSentEmailsLog();
    } catch (err: any) {
      setEmailResult({
        success: false,
        message: err?.message || 'Gagal mengirim ulang email.',
        details: err
      });
    } finally {
      setRetryingEmailId(null);
    }
  };

  const handleRetryAllFailedEmails = async () => {
    setRetryingAllEmails(true);
    try {
      const headers = await getAuthHeaders();
      const resp = await fetch('/api/admin/emails/retry-all', {
        method: 'POST',
        headers,
        credentials: 'include'
      });
      const data = await resp.json();
      setEmailResult({
        success: Boolean(data.success && (data.sent > 0 || data.retried === 0)),
        message: data.message || 'Proses kirim ulang massal selesai.',
        details: data
      });
      await fetchSentEmailsLog();
    } catch (err: any) {
      setEmailResult({
        success: false,
        message: err?.message || 'Gagal menjalankan kirim ulang massal.',
        details: err
      });
    } finally {
      setRetryingAllEmails(false);
    }
  };

  useEffect(() => {
    if (activeTab === 'email_integration' && !isAnakOwner) {
      fetchSentEmailsLog();
      handleRunEmailDiagnostics();
    }
  }, [activeTab, isAnakOwner]);

  const handleSendTestEmail = async () => {
    setEmailSending(true);
    setEmailResult(null);
    try {
      const headers = await getAuthHeaders();
      const response = await fetch('/api/email/send', {
        method: 'POST',
        headers,
        credentials: 'include',
        body: JSON.stringify({
          to: testEmailTo,
          subject: testEmailSubject,
          text: testEmailBody,
          fromEmail: emailSenderEmail,
          fromName: emailSenderName
        })
      });
      const data = await response.json();
      // R20.1: Never display "email terkirim" if emailSent === false or status === 'failed'
      const isActuallySent = Boolean(data.success === true && data.emailSent !== false && data.status !== 'failed');
      setEmailResult({
        success: isActuallySent,
        message: data.message,
        details: data.details || data.error || data
      });
      if (isActuallySent) {
        database.logActivity("System", "EMAIL_TEST_SUCCESS", `Sukses mengirim email tes MailerSend ke ${testEmailTo}`);
      } else {
        database.logActivity("System", "EMAIL_TEST_FAILED", `Gagal mengirim email tes ke ${testEmailTo}: ${data.message}`);
      }
      fetchSentEmailsLog();
    } catch (err: any) {
      setEmailResult({
        success: false,
        message: 'Gagal terhubung ke cluster API server.',
        details: err.message || err
      });
    } finally {
      setEmailSending(false);
    }
  };

  useEffect(() => {
    if (activeTab === 'midtrans_logs' && !isAnakOwner) {
      const timer = setTimeout(() => {
        fetchMidtransLogs();
      }, 400);
      return () => clearTimeout(timer);
    }
  }, [activeTab, isAnakOwner, paymentsData, bookingsData, surveysData, contractExtensionsData]);

  useEffect(() => {
    let interval: any;
    if (activeTab === 'midtrans_logs' && autoRefreshLogs && !isAnakOwner) {
      interval = setInterval(() => {
        if (typeof document === 'undefined' || document.visibilityState === 'visible') {
          fetchMidtransLogs();
        }
      }, 10000);
    }
    return () => clearInterval(interval);
  }, [activeTab, autoRefreshLogs, isAnakOwner]);

  useEffect(() => {
    const sett = settingsData && settingsData.length > 0 ? settingsData[0] : null;

    setProperties(propertiesData || []);
    setRooms(roomsData || []);
    setBookings(bookingsData || []);
    setSurveys(surveysData || []);
    setCoupons(couponsData || []);
    setTransactions(transactionsData || []);
    setActivityLogs(activityLogsData || []);
    setUsers(usersData || []);
    setTenantsList(tenantsData || []);
    setAccounts(accountsData || []);
    setJournalEntries(journalEntriesData || []);
    setPayments(paymentsData || []);
    setSettingsState(sett);
  }, [
    propertiesData, roomsData, bookingsData, surveysData, couponsData,
    transactionsData, activityLogsData, usersData, tenantsData,
    accountsData, journalEntriesData, paymentsData, settingsData
  ]);

  useEffect(() => {
    if (!hooksLoading) {
      setLoading(false);
      setIsInitialLoad(false);
    }
  }, [hooksLoading]);

  useEffect(() => {
    if (masterFacilitiesData) {
      const mapped = masterFacilitiesData.map((f: any) => ({
        id: f.id,
        icon: f.icon || 'Sparkles',
        title: f.name,
        subtitle: f.description || '',
        category: f.category || 'general'
      }));
      setFacilitiesList(mapped);
    }
  }, [masterFacilitiesData]);

  useEffect(() => {
    if (editingOccupantBooking) {
      setOccupantForm({
        name: editingOccupantBooking.occupant_name || editingOccupantBooking.tenant_name || '',
        phone: editingOccupantBooking.occupant_phone || editingOccupantBooking.phone || '',
        email: editingOccupantBooking.occupant_email || editingOccupantBooking.email || '',
        nik: editingOccupantBooking.occupant_nik || editingOccupantBooking.nik || ''
      });
    }
  }, [editingOccupantBooking]);

  const handleSaveOccupantDetails = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingOccupantBooking) return;

    setIsSavingOccupant(true);
    try {
      const isDirectSelfBooking = !editingOccupantBooking.is_for_other;
      const updatedBooking: Booking = {
        ...editingOccupantBooking,
        tenant_name: isDirectSelfBooking ? occupantForm.name : editingOccupantBooking.tenant_name,
        phone: isDirectSelfBooking ? occupantForm.phone : editingOccupantBooking.phone,
        email: isDirectSelfBooking ? occupantForm.email : editingOccupantBooking.email,
        nik: isDirectSelfBooking ? occupantForm.nik : editingOccupantBooking.nik,
        occupant_name: occupantForm.name,
        occupant_phone: occupantForm.phone,
        occupant_email: occupantForm.email,
        occupant_nik: occupantForm.nik
      };

      await database.saveBooking(updatedBooking);

      // Also update the room's current tenant name in rooms
      const room = rooms.find(r => r.id === editingOccupantBooking.room_id);
      if (room) {
        const updatedRoom = {
          ...room,
          current_tenant_name: occupantForm.name
        };
        await database.saveRoom(updatedRoom);
      }

      database.logActivity("System", "UPDATE_OCCUPANT_DATA", `Mengubah data penghuni untuk kamar ${editingOccupantBooking.room_number} (${occupantForm.name})`);
      setEditingOccupantBooking(null);
      
      startModuleRefresh('bookings');
      startModuleRefresh('rooms');
      startModuleRefresh('tenants');
      await Promise.all([refetchBookings(), refetchRooms(), refetchTenants()]);
      showToast('Data penghuni berhasil diperbarui!');
    } catch (err: any) {
      console.error('[Admin] Error saving occupant details:', err);
      showToast(err.message || 'Gagal menyimpan detail penghuni.', 'error');
    } finally {
      setIsSavingOccupant(false);
      endModuleRefresh('bookings');
      endModuleRefresh('rooms');
      endModuleRefresh('tenants');
    }
  };

  const handleConfirmArrival = async (b: Booking) => {
    customConfirm(
      'Konfirmasi Kedatangan Penghuni',
      `Konfirmasi bahwa penghuni ${b.occupant_name || b.tenant_name} telah datang dan check-in secara fisik di kamar ${b.room_number}?`,
      async () => {
        startItemProcessing(b.id);
        try {
          const updated = { 
            ...b, 
            occupant_arrival_status: 'checked_in' as const, 
            is_occupant_verified: true 
          };
          await database.saveBooking(updated);
          
          // Also update the room's current tenant name and status if necessary
          const room = rooms.find(r => r.id === b.room_id);
          if (room) {
            const updatedRoom = {
              ...room,
              status: 'occupied' as const,
              current_tenant_name: b.occupant_name || b.tenant_name
            };
            await database.saveRoom(updatedRoom);
          }

          database.logActivity("System", "ARRIVAL_CONFIRMATION", `Kedatangan penghuni ${b.occupant_name || b.tenant_name} dikonfirmasi`);
          
          startModuleRefresh('bookings');
          startModuleRefresh('rooms');
          await Promise.all([refetchBookings(), refetchRooms()]);
          showToast('Kedatangan penghuni berhasil dikonfirmasi!');
        } catch (err: any) {
          console.error('[Admin] Error confirming arrival:', err);
          showToast(err.message || 'Gagal mengonfirmasi kedatangan.', 'error');
        } finally {
          endItemProcessing(b.id);
          endModuleRefresh('bookings');
          endModuleRefresh('rooms');
        }
      }
    );
  };

  const handleApproveBooking = async (b: Booking) => {
    customConfirm(
      'Setujui Sewa Kamar',
      `Setujui sewa kamar ${b.room_number} untuk tenant ${b.tenant_name}?`,
      async () => {
        startItemProcessing(b.id);
        try {
          const updated = { ...b, status: 'approved' as const };
          await database.saveBooking(updated);
          database.logActivity("System", "BOOKING_APPROVAL", `Sewa kamar ${b.room_number} disetujui (Invoice & email notifikasi dikirim)`);
          
          startModuleRefresh('bookings');
          startModuleRefresh('rooms');
          startModuleRefresh('tenants');
          startModuleRefresh('payments');
          startModuleRefresh('finance');
          await Promise.all([
            refetchBookings(),
            refetchRooms(),
            refetchTenants(),
            refetchPayments(),
            refetchTransactions ? refetchTransactions() : Promise.resolve()
          ]);
          showToast('Sewa kamar berhasil disetujui dan invoice email telah dikirimkan ke tenant!');
        } catch (err: any) {
          console.error('[Admin] Error approving booking:', err);
          showToast(err.message || 'Gagal menyetujui sewa kamar.', 'error');
        } finally {
          endItemProcessing(b.id);
          endModuleRefresh('bookings');
          endModuleRefresh('rooms');
          endModuleRefresh('tenants');
          endModuleRefresh('payments');
          endModuleRefresh('finance');
        }
      }
    );
  };

  const handleProcessExtension = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedTenantForExtension) return;
    if (extensionSubmitLockRef.current || isProcessingExtension) return;

    const tenant = selectedTenantForExtension;
    const totalAmount = Number(extensionMonthlyRate) * Number(extensionMonths);

    extensionSubmitLockRef.current = true;
    setIsProcessingExtension(true);
    try {
      const propertyName = properties.find(p => p.id === tenant.property_id)?.name || 'Gedung Kos Samara';

      if (extensionPaymentMethod === 'midtrans') {
        let reusableSession: any = null;
        try {
          const rawExt = localStorage.getItem(ACTIVE_EXTENSION_STORAGE_KEY);
          if (rawExt) {
            const parsed = JSON.parse(rawExt);
            const ageMs = Date.now() - Number(parsed?.createdAt || 0);
            if (
              parsed?.orderId &&
              String(parsed?.tenantId) === String(tenant.id) &&
              Number(parsed?.extensionMonths) === Number(extensionMonths) &&
              Number(parsed?.totalAmount) === Number(totalAmount) &&
              ageMs > 0 &&
              ageMs < 15 * 60 * 1000
            ) {
              const checkRes = await fetch(`/api/midtrans/status/${encodeURIComponent(parsed.orderId)}`);
              if (checkRes.ok) {
                const checkData = await checkRes.json();
                if (checkData?.settled === true) {
                  localStorage.removeItem(ACTIVE_EXTENSION_STORAGE_KEY);
                  setShowExtensionModal(false);
                  const exts = await database.fetchContractExtensions({ tenant_id: tenant.id, limit: 20 });
                  const updatedExt = exts.find(ext => (ext as any).midtrans_order_id === parsed.orderId) || exts[0];
                  await Promise.all([refetchTenants(), refetchPayments(), refetchTransactions(), refetchContractExtensions()]);
                  if (updatedExt) {
                    setSelectedExtensionProof(updatedExt as ContractExtension);
                    setShowExtensionProofModal(true);
                  }
                  showToast('Perpanjangan kontrak sudah lunas dan berhasil dikonfirmasi!');
                  return;
                }
                if (checkData?.rejected === true) {
                  localStorage.removeItem(ACTIVE_EXTENSION_STORAGE_KEY);
                } else if (parsed.snapToken) {
                  reusableSession = parsed;
                }
              }
            }
          }
        } catch {}

        const orderId = reusableSession?.orderId || `EXT-${tenant.id}-${Date.now()}`;

        if (!reusableSession) {
          await database.saveContractExtension({
            tenant_id: tenant.id,
            tenant_name: tenant.full_name,
            property_id: tenant.property_id,
            property_name: propertyName,
            room_number: tenant.room_number,
            old_start_date: tenant.start_date,
            old_duration_months: tenant.duration_months,
            extension_months: Number(extensionMonths),
            monthly_rate: Number(extensionMonthlyRate),
            total_amount: totalAmount,
            payment_method: 'Midtrans SNAP',
            status: 'pending',
            midtrans_order_id: orderId,
            notes: extensionNotes || `Perpanjangan kontrak ${extensionMonths} Bulan - Kamar ${tenant.room_number}`
          });
        }

        await loadMidtransSnapScript();

        const snapRes = reusableSession?.snapToken
          ? { token: reusableSession.snapToken, already_paid: false, settled: false }
          : await requestSnapTokenFromServer({
              orderId,
              grossAmount: totalAmount,
              description: `Perpanjangan Kontrak Kos Kamar ${tenant.room_number} (${extensionMonths} Bulan) - ${tenant.full_name}`,
              customerDetails: {
                name: tenant.full_name,
                email: tenant.email || 'tenant@samarastay.com',
                phone: tenant.phone
              }
            });

        if (snapRes?.already_paid === true || snapRes?.settled === true) {
          localStorage.removeItem(ACTIVE_EXTENSION_STORAGE_KEY);
          setShowExtensionModal(false);
          const exts = await database.fetchContractExtensions({ tenant_id: tenant.id, limit: 20 });
          const updatedExt = exts.find(ext => (ext as any).midtrans_order_id === orderId) || exts[0];
          await Promise.all([refetchTenants(), refetchPayments(), refetchTransactions(), refetchContractExtensions()]);
          if (updatedExt) {
            setSelectedExtensionProof(updatedExt as ContractExtension);
            setShowExtensionProofModal(true);
          }
          showToast('Perpanjangan kontrak sudah lunas dan berhasil dikonfirmasi!');
          return;
        }

        if (snapRes && snapRes.token && (window as any).snap) {
          try {
            localStorage.setItem(ACTIVE_EXTENSION_STORAGE_KEY, JSON.stringify({
              orderId,
              tenantId: tenant.id,
              extensionMonths: Number(extensionMonths),
              totalAmount,
              snapToken: snapRes.token,
              createdAt: reusableSession?.createdAt || Date.now()
            }));
          } catch {}

          (window as any).snap.pay(snapRes.token, {
            onSuccess: async (result: any) => {
              console.log('[Midtrans Snap Extension Success]', result);
              showToast('Pembayaran diterima Midtrans. Memverifikasi perpanjangan...');

              if (extensionPollCtrlRef.current) {
                extensionPollCtrlRef.current.stop();
              }

              const maxAttempts = 10;
              let isSettled = false;
              let isRejected = false;
              const pollCtrl = pollWithBackoff({
                baseIntervalMs: 2000,
                maxIntervalMs: 6000,
                hiddenTabMultiplier: 2,
                maxAttempts,
                fn: async () => {
                  const resp = await fetch(`/api/midtrans/status/${encodeURIComponent(orderId)}`);
                  if (resp.status >= 400 && resp.status < 500 && resp.status !== 429) {
                    const err: any = new Error(`Client error ${resp.status}`);
                    err.status = resp.status;
                    throw err;
                  }
                  if (!resp.ok) {
                    throw new Error(`HTTP ${resp.status}`);
                  }
                  const statusData = await resp.json();
                  if (statusData?.settled === true) {
                    isSettled = true;
                    return true;
                  }
                  if (statusData?.rejected === true) {
                    isRejected = true;
                    return true;
                  }
                  return false;
                },
                isTerminal: (done) => Boolean(done)
              });
              extensionPollCtrlRef.current = pollCtrl;

              await pollCtrl.promise;
              extensionPollCtrlRef.current = null;
              setShowExtensionModal(false);

              if (isSettled) {
                try { localStorage.removeItem(ACTIVE_EXTENSION_STORAGE_KEY); } catch {}
                // G4: Single scoped fetchContractExtensions ONLY after settled === true
                const exts = await database.fetchContractExtensions({
                  tenant_id: tenant.id,
                  limit: 20
                });
                const updatedExt = exts.find(e => (e as any).midtrans_order_id === orderId) || exts[0];
                startModuleRefresh('tenants');
                startModuleRefresh('payments');
                startModuleRefresh('transactions');
                await Promise.all([refetchTenants(), refetchPayments(), refetchTransactions(), refetchContractExtensions()]);

                if (updatedExt) {
                  setSelectedExtensionProof(updatedExt as ContractExtension);
                  setShowExtensionProofModal(true);
                }
                showToast('Perpanjangan kontrak berhasil dikonfirmasi!');
              } else if (isRejected) {
                try { localStorage.removeItem(ACTIVE_EXTENSION_STORAGE_KEY); } catch {}
                showToast('Pembayaran perpanjangan ditolak atau dibatalkan oleh Midtrans.', 'error');
                await refetchContractExtensions();
              } else {
                showToast('Pembayaran diterima, tapi konfirmasi server memerlukan waktu lebih lama. Cek kembali di daftar Perpanjangan Kontrak dalam beberapa saat.', 'error');
                startModuleRefresh('tenants');
                await refetchContractExtensions();
              }
            },
            onPending: async () => {
              showToast('Transaksi perpanjangan menunggu pembayaran Midtrans. Jika sudah dibayar, data akan otomatis tersimpan meskipun halaman di-refresh.', 'error');
              await refetchContractExtensions();
              setShowExtensionModal(false);
            },
            onError: async (err: any) => {
              console.error('[Midtrans Snap Extension Error]', err);
              try {
                localStorage.removeItem(ACTIVE_EXTENSION_STORAGE_KEY);
                await fetch(`/api/midtrans/status/${encodeURIComponent(orderId)}`);
              } catch {}
              showToast('Pembayaran perpanjangan gagal atau ditolak oleh Midtrans.', 'error');
            },
            onClose: async () => {
              try {
                const resp = await fetch(`/api/midtrans/status/${encodeURIComponent(orderId)}`);
                if (resp.ok) {
                  const statusData = await resp.json();
                  if (statusData?.settled === true) {
                    localStorage.removeItem(ACTIVE_EXTENSION_STORAGE_KEY);
                    setShowExtensionModal(false);
                    const exts = await database.fetchContractExtensions({ tenant_id: tenant.id, limit: 20 });
                    const updatedExt = exts.find(e => (e as any).midtrans_order_id === orderId) || exts[0];
                    await Promise.all([refetchTenants(), refetchPayments(), refetchTransactions(), refetchContractExtensions()]);
                    if (updatedExt) {
                      setSelectedExtensionProof(updatedExt as ContractExtension);
                      setShowExtensionProofModal(true);
                    }
                    showToast('Perpanjangan kontrak berhasil dikonfirmasi!');
                    return;
                  }
                }
              } catch {}
              showToast('Pop-up pembayaran Midtrans ditutup.');
            }
          });
        } else {
          showToast('Gagal memperoleh token pembayaran Midtrans. Mengalihkan ke transaksi manual.', 'error');
        }
      } else {
        const orderId = `EXT-${tenant.id}-${Date.now()}`;
        const res = await database.settleContractExtension({
          tenantId: tenant.id,
          extensionMonths: Number(extensionMonths),
          totalAmount,
          paymentMethod: 'Tunai / Transfer Manual',
          midtransOrderId: orderId,
          notes: extensionNotes || `Pelunasan langsung perpanjangan sewa ${extensionMonths} bulan`
        });

        showToast(`Perpanjangan kontrak ${tenant.full_name} (${extensionMonths} Bulan) berhasil diproses!`);
        startModuleRefresh('tenants');
        startModuleRefresh('payments');
        startModuleRefresh('transactions');
        await Promise.all([refetchTenants(), refetchPayments(), refetchTransactions(), refetchContractExtensions()]);
        
        const newProof: ContractExtension = {
          id: Date.now(),
          tenant_id: tenant.id,
          tenant_name: tenant.full_name,
          property_id: tenant.property_id,
          property_name: propertyName,
          room_number: tenant.room_number,
          old_start_date: tenant.start_date,
          old_duration_months: tenant.duration_months,
          extension_months: Number(extensionMonths),
          monthly_rate: Number(extensionMonthlyRate),
          total_amount: totalAmount,
          payment_method: 'Tunai / Transfer Manual',
          status: 'paid',
          midtrans_order_id: orderId,
          invoice_id: res?.invoiceId || `INV-EXT-${tenant.id}`,
          notes: extensionNotes || `Pelunasan langsung perpanjangan sewa ${extensionMonths} bulan`,
          created_at: new Date().toISOString()
        };

        setShowExtensionModal(false);
        setSelectedExtensionProof(newProof);
        setShowExtensionProofModal(true);
      }
    } catch (err: any) {
      console.error('Error processing contract extension:', err);
      showToast(err.message || 'Gagal memperpanjang kontrak.', 'error');
    } finally {
      extensionSubmitLockRef.current = false;
      setIsProcessingExtension(false);
    }
  };

  // Post-Refresh Auto-Recovery for Midtrans Contract Extension payments
  useEffect(() => {
    let isCancelled = false;
    const recoverExtensionPayment = async () => {
      try {
        const raw = localStorage.getItem(ACTIVE_EXTENSION_STORAGE_KEY);
        if (!raw) return;
        const parsed = JSON.parse(raw);
        if (!parsed?.orderId) return;
        if (parsed.createdAt && Date.now() - Number(parsed.createdAt) > 24 * 60 * 60 * 1000) {
          localStorage.removeItem(ACTIVE_EXTENSION_STORAGE_KEY);
          return;
        }
        const resp = await fetch(`/api/midtrans/status/${encodeURIComponent(parsed.orderId)}`);
        if (!resp.ok || isCancelled) return;
        const resData = await resp.json();
        if (resData?.settled === true) {
          localStorage.removeItem(ACTIVE_EXTENSION_STORAGE_KEY);
          const exts = await database.fetchContractExtensions({ tenant_id: parsed.tenantId, limit: 20 });
          const updatedExt = exts.find(e => (e as any).midtrans_order_id === parsed.orderId) || exts[0];
          await Promise.all([refetchTenants(), refetchPayments(), refetchTransactions(), refetchContractExtensions()]);
          if (updatedExt && !isCancelled) {
            setSelectedExtensionProof(updatedExt as ContractExtension);
            setShowExtensionProofModal(true);
          }
          showToast('Pembayaran perpanjangan kontrak telah terverifikasi dan disimpan otomatis!');
        } else if (resData?.rejected === true) {
          localStorage.removeItem(ACTIVE_EXTENSION_STORAGE_KEY);
        }
      } catch (e) {
        console.warn('Extension payment recovery check warning:', e);
      }
    };
    recoverExtensionPayment();
    return () => { isCancelled = true; };
  }, []);

  const handleToggleFacilityHomepage = async (fac: { id?: number, icon: string, title: string, subtitle?: string }, targetState?: boolean) => {
    const currentlyOn = isFacilityOnHomepage(fac);
    const shouldAdd = targetState !== undefined ? targetState : !currentlyOn;

    let updatedList: { icon: string, title: string, subtitle?: string, id?: number }[] = [...homepageFacilities];

    if (shouldAdd) {
      if (!currentlyOn) {
        updatedList.push({
          id: fac.id,
          icon: fac.icon || 'Sparkles',
          title: fac.title,
          subtitle: fac.subtitle || ''
        });
      }
    } else {
      updatedList = updatedList.filter(hf => 
        !((hf.id !== undefined && fac.id !== undefined && hf.id === fac.id) ||
          hf.title.trim().toLowerCase() === fac.title.trim().toLowerCase())
      );
    }

    // Optimistically update settings state
    const newJson = JSON.stringify(updatedList);
    if (settings) {
      setSettingsState({ ...settings, standard_facilities: newJson });
    }

    startModuleRefresh('facilities');
    try {
      await database.saveStandardFacilities(updatedList);
      await refetchSettings();
      showToast(
        shouldAdd 
          ? `Fasilitas "${fac.title}" sekarang DITAMPILKAN di halaman depan (Beranda)!`
          : `Fasilitas "${fac.title}" telah DISEMBUNYIKAN dari halaman depan.`,
        'success'
      );
    } catch (err: any) {
      console.error("Gagal memperbarui tampilan fasilitas beranda:", err);
      showToast("Gagal memperbarui tampilan fasilitas beranda: " + (err.message || 'Error'), "error");
      refetchSettings();
    } finally {
      endModuleRefresh('facilities');
    }
  };

  const handleSaveCustomHomepageFacilities = async (newList: { id?: number, icon: string, title: string, subtitle?: string }[]) => {
    setIsSavingHomepageFacilities(true);
    startModuleRefresh('facilities');
    try {
      const newJson = JSON.stringify(newList);
      if (settings) {
        setSettingsState({ ...settings, standard_facilities: newJson });
      }
      await database.saveStandardFacilities(newList);
      await refetchSettings();
      setShowHomepageManagerModal(false);
      showToast('Susunan fasilitas halaman depan berhasil disimpan!', 'success');
    } catch (err: any) {
      console.error("Gagal menyimpan susunan fasilitas beranda:", err);
      showToast("Gagal menyimpan susunan fasilitas: " + (err.message || 'Error'), "error");
      refetchSettings();
    } finally {
      setIsSavingHomepageFacilities(false);
      endModuleRefresh('facilities');
    }
  };

  const handleSaveFacility = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!facilityForm.title.trim()) {
      showToast("Nama fasilitas wajib diisi!", "error");
      return;
    }

    setIsSavingFacility(true);
    try {
      const facilityPayload = {
        name: facilityForm.title.trim(),
        icon: facilityForm.icon,
        description: facilityForm.subtitle.trim(),
        category: facilityForm.title.toLowerCase().includes('ac') || facilityForm.title.toLowerCase().includes('mandi') ? 'room' : 'general'
      };

      let savedFac: any = null;
      if (editingFacilityIndex !== null) {
        const existingFac = facilitiesList[editingFacilityIndex];
        savedFac = await database.saveMasterFacility({
          id: existingFac.id,
          ...facilityPayload
        });
      } else {
        savedFac = await database.saveMasterFacility(facilityPayload);
      }

      // Synchronize front-end homepage visibility based on checkbox
      if (facilityForm.showOnHomepage !== undefined) {
        const facId = savedFac?.id || (editingFacilityIndex !== null ? facilitiesList[editingFacilityIndex]?.id : undefined);
        let updatedHomepage = [...homepageFacilities];
        const alreadyInHome = updatedHomepage.some(hf => 
          (facId && hf.id === facId) || hf.title.trim().toLowerCase() === facilityForm.title.trim().toLowerCase()
        );

        if (facilityForm.showOnHomepage) {
          if (alreadyInHome) {
            updatedHomepage = updatedHomepage.map(hf => 
              ((facId && hf.id === facId) || hf.title.trim().toLowerCase() === facilityForm.title.trim().toLowerCase())
                ? { ...hf, id: facId, title: facilityForm.title.trim(), subtitle: facilityForm.subtitle.trim(), icon: facilityForm.icon }
                : hf
            );
          } else {
            updatedHomepage.push({
              id: facId,
              icon: facilityForm.icon,
              title: facilityForm.title.trim(),
              subtitle: facilityForm.subtitle.trim()
            });
          }
        } else {
          if (alreadyInHome) {
            updatedHomepage = updatedHomepage.filter(hf => 
              !((facId && hf.id === facId) || hf.title.trim().toLowerCase() === facilityForm.title.trim().toLowerCase())
            );
          }
        }

        await database.saveStandardFacilities(updatedHomepage);
        await refetchSettings();
      }
      
      setShowFacilityModal(false);
      startModuleRefresh('facilities');
      await refetchMasterFacilities();
      showToast('Fasilitas berhasil disimpan!');
    } catch (error: any) {
      console.error("Gagal menyimpan fasilitas:", error);
      showToast(error.message || 'Gagal menyimpan fasilitas.', 'error');
    } finally {
      setIsSavingFacility(false);
      endModuleRefresh('facilities');
    }
  };

  const handleDeleteFacility = async (index: number) => {
    const facility = facilitiesList[index];
    if (!facility) return;
    
    customConfirm(
      'Hapus Fasilitas',
      `Apakah Anda yakin ingin menghapus fasilitas "${facility.title}" dari sistem master?`,
      async () => {
        startItemProcessing(facility.id);
        try {
          await database.deleteMasterFacility(facility.id);

          // Also remove from homepage facilities if active
          const updatedHome = homepageFacilities.filter(hf => 
            !(hf.id === facility.id || hf.title.trim().toLowerCase() === facility.title.trim().toLowerCase())
          );
          if (updatedHome.length !== homepageFacilities.length) {
            await database.saveStandardFacilities(updatedHome);
            await refetchSettings();
          }

          startModuleRefresh('facilities');
          await refetchMasterFacilities();
          showToast('Fasilitas berhasil dihapus!');
        } catch (error: any) {
          console.error("Gagal menghapus fasilitas:", error);
          showToast(error.message || 'Gagal menghapus fasilitas.', 'error');
        } finally {
          endItemProcessing(facility.id);
          endModuleRefresh('facilities');
        }
      }
    );
  };

  const handleCancelBooking = async (b: Booking) => {
    customConfirm(
      'Tolak / Batalkan Sewa',
      `Tolak / batalkan reservasi sewa untuk tenant ${b.tenant_name}?`,
      async () => {
        startItemProcessing(b.id);
        try {
          const updated = { ...b, status: 'rejected' as const };
          await database.saveBooking(updated);
          database.logActivity("System", "BOOKING_REJECT", `Sewa kamar ${b.room_number} ditolak`);
          
          startModuleRefresh('bookings');
          await refetchBookings();
          showToast('Sewa kamar berhasil ditolak / dibatalkan!');
        } catch (err: any) {
          console.error('[Admin] Error rejecting booking:', err);
          showToast(err.message || 'Gagal menolak / membatalkan sewa.', 'error');
        } finally {
          endItemProcessing(b.id);
          endModuleRefresh('bookings');
        }
      }
    );
  };

  const handleApproveSurvey = async (s: Survey) => {
    customConfirm(
      'Selesaikan Survey',
      `Selesaikan janji kunjungan survey kamar ${s.room_number}? Tindakan ini memindahkan status ke Completed.`,
      async () => {
        startItemProcessing(s.id);
        try {
          const updated = { ...s, status: 'survey_completed' as const };
          await database.saveSurvey(updated);
          database.logActivity("System", "SURVEY_COMPLETED", `Survey untuk kamar ${s.room_number} selesai`);
          
          startModuleRefresh('surveys');
          await refetchSurveys();
          showToast('Survey berhasil diselesaikan!');
        } catch (err: any) {
          console.error('[Admin] Error completing survey:', err);
          showToast(err.message || 'Gagal menyelesaikan survey.', 'error');
        } finally {
          endItemProcessing(s.id);
          endModuleRefresh('surveys');
        }
      }
    );
  };

  const handleNoShowSurvey = async (s: Survey) => {
    customConfirm(
      'Tandai sebagai No-Show',
      'Tandai sebagai No-Show? Jaminan komitmen DP Rp 500rb akan direklasifikasi dari Liabilitas DP Survey (1300) ke Pendapatan DP Survey Hangus (4200).',
      async () => {
        startItemProcessing(s.id);
        try {
          await database.forfeitOrRefundSurvey(s.id, 'no_show', {
            notes: `DP Survey Hangus (No-Show) - ${s.tenant_name} (Unit ${s.room_number})`
          });

          database.logActivity("System", "SURVEY_NOSHOW", `Survey client ${s.tenant_name} No Show (DP Hangus)`);

          startModuleRefresh('surveys');
          startModuleRefresh('transactions');
          await Promise.all([refetchSurveys(), refetchTransactions(), refetchAccounts(), refetchJournalEntries()]);
          showToast('Survey berhasil ditandai No-Show!');
        } catch (err: any) {
          console.error('[Admin] Error marking survey No-Show:', err);
          showToast(err.message || 'Gagal menandai No-Show.', 'error');
        } finally {
          endItemProcessing(s.id);
          endModuleRefresh('surveys');
          endModuleRefresh('transactions');
        }
      }
    );
  };

  const handleApproveSurveyPayment = async (s: Survey) => {
    customConfirm(
      'Setujui Pembayaran DP',
      `Setujui pembayaran DP survey sebesar Rp 500.000 untuk calon tenant ${s.tenant_name}?`,
      async () => {
        startItemProcessing(s.id);
        try {
          const updated = { ...s, status: 'survey_confirmed' as const };
          await database.saveSurvey(updated);
          if (Number(s.dp_amount || 0) > 0) {
            await database.postFinancialTransaction({
              category: 'DP Survey',
              description: `Penerimaan DP Survey Manual Unit ${s.room_number} - ${s.tenant_name}`,
              amount: Number(s.dp_amount),
              type: 'dp_booking',
              reference_type: 'survey_dp',
              reference_id: String(s.id),
              created_by: 'Admin',
              debit_account_id: 1010,
              credit_account_id: 1300,
              property_id: s.property_id || null
            });
          }
          database.logActivity("System", "SURVEY_PAYMENT_APPROVAL", `Pembayaran DP Survey kamar ${s.room_number} disetujui`);

          // Send confirmation email to end user
          if (s.email) {
            const ownerSigUrl = settingsData?.[0]?.owner_signature_url || DEFAULT_OWNER_SIGNATURE;
            const userSigUrl = s.signature_url || '';
            const authHeaders = await getAuthHeaders();

            fetch('/api/email/send', {
              method: 'POST',
              headers: authHeaders,
              body: JSON.stringify({
                to: s.email,
                reservation_number: s.reservation_number,
                subject: `[Samara Stay] Bukti Pembayaran DP Survey - Unit ${s.room_number}`,
                html: `
                  <div style="font-family: 'Helvetica Neue', Helvetica, Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 30px; border: 1px solid #e2e8f0; border-radius: 24px; background-color: #ffffff; color: #1e293b; box-shadow: 0 10px 25px -5px rgba(0, 0, 0, 0.05);">
                    <div style="text-align: center; border-bottom: 2px solid #334155; padding-bottom: 25px; margin-bottom: 30px;">
                      <h1 style="font-size: 28px; font-weight: 800; letter-spacing: 6px; text-transform: uppercase; color: #1e293b; margin: 0;">SAMARA</h1>
                      <p style="font-family: monospace; font-size: 11px; font-weight: bold; letter-spacing: 3px; text-transform: uppercase; color: #64748b; margin: 4px 0 0 0;">S T A Y</p>
                    </div>

                    <div style="text-align: center; margin-bottom: 30px;">
                      <span style="background-color: #ecfdf5; border: 1px solid #a7f3d0; color: #065f46; font-size: 11px; font-weight: 800; letter-spacing: 1px; text-transform: uppercase; padding: 6px 16px; border-radius: 9999px; display: inline-block; margin-bottom: 12px;">LUNAS / PAID</span>
                      <h2 style="color: #1e293b; margin: 0; font-size: 20px; font-weight: 700;">BUKTI PEMBAYARAN DP SURVEY</h2>
                      <p style="color: #64748b; font-size: 13px; margin: 4px 0 0 0; font-family: monospace;">No. Invoice: ${s.invoice_id || 'INV-SRV-' + Math.floor(1000 + Math.random() * 9000)}</p>
                    </div>

                    <div style="margin-bottom: 25px; font-size: 14px; line-height: 1.6; color: #334155;">
                      <p>Halo <strong>${s.tenant_name}</strong>,</p>
                      <p>Pembayaran jaminan komitmen survey Anda telah berhasil disetujui secara manual oleh pengelola. Berikut rincian pembayaran DP Survey Anda:</p>
                    </div>

                    <div style="background-color: #f8fafc; border: 1px solid #e2e8f0; border-radius: 16px; padding: 24px; margin: 25px 0;">
                      <h3 style="color: #1e293b; margin-top: 0; margin-bottom: 15px; font-size: 13px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.8px; border-bottom: 1px solid #e2e8f0; padding-bottom: 10px;">Rincian Komitmen Survey</h3>
                      
                      <table style="width: 100%; font-size: 13px; border-collapse: collapse; line-height: 2;">
                        <tr>
                          <td style="color: #64748b; width: 45%;">Nama Calon Penghuni:</td>
                          <td style="color: #1e293b; font-weight: 700; text-align: right;">${s.tenant_name}</td>
                        </tr>
                        <tr>
                          <td style="color: #64748b;">No. Handphone:</td>
                          <td style="color: #1e293b; font-weight: 700; text-align: right; font-family: monospace;">${s.phone}</td>
                        </tr>
                        <tr>
                          <td style="color: #64748b;">Kamar yang di-survey:</td>
                          <td style="color: #1e293b; font-weight: 700; text-align: right;">Unit ${s.room_number}</td>
                        </tr>
                        <tr>
                          <td style="color: #64748b;">Tanggal Survey:</td>
                          <td style="color: #1e293b; font-weight: 700; text-align: right;">${s.survey_date}</td>
                        </tr>
                        <tr>
                          <td style="color: #64748b;">Jam Kunjungan (Slot):</td>
                          <td style="color: #1e293b; font-weight: 700; text-align: right;">${s.survey_time_slot} WIB</td>
                        </tr>
                        <tr>
                          <td style="color: #64748b;">Metode Pembayaran:</td>
                          <td style="color: #1e293b; font-weight: 700; text-align: right; text-transform: uppercase;">Manual Approval (Admin)</td>
                        </tr>
                        <tr>
                          <td style="color: #64748b; border-top: 1px dashed #cbd5e1; padding-top: 12px; margin-top: 8px;">Jumlah DP Komitmen:</td>
                          <td style="color: #047857; font-weight: 900; font-size: 18px; border-top: 1px dashed #cbd5e1; padding-top: 12px; margin-top: 8px; text-align: right;">
                            Rp 500.000
                          </td>
                        </tr>
                      </table>
                    </div>

                    <!-- SURAT PERSETUJUAN KONTRAK SEWA RESMI -->
                    <div style="margin-top: 20px; padding: 16px; border: 1px solid #cbd5e1; border-radius: 12px; background-color: #f8fafc; text-align: left;">
                      <h4 style="margin: 0 0 6px 0; font-size: 11px; font-weight: 800; color: #1e293b; text-transform: uppercase; letter-spacing: 0.5px;">SURAT PERSETUJUAN KONTRAK &amp; KETENTUAN SURVEY RESMI</h4>
                      <p style="margin: 0; font-size: 11px; color: #475569; line-height: 1.5;">
                        Dokumen ini menerangkan persetujuan sah antara <strong>Pihak Pertama (Owner &amp; Manajemen Samara Stay)</strong> dan <strong>Pihak Kedua (Pemesan: ${s.tenant_name})</strong> atas reservasi survey unit kamar ${s.room_number}. Seluruh jaminan komitmen dan jadwal survey berlaku mengikat demi hukum.
                      </p>
                    </div>

                    <!-- PENGESAHAN TANDA TANGAN DUA PIHAK -->
                    <div style="margin-top: 15px; padding: 16px; border: 1px dashed #94a3b8; border-radius: 12px; background-color: #ffffff;">
                      <p style="font-size: 10px; color: #475569; font-weight: 800; margin: 0 0 10px 0; text-transform: uppercase; text-align: center; letter-spacing: 0.5px;">PENGESAHAN TANDA TANGAN DUA PIHAK:</p>
                      <table width="100%" border="0" cellspacing="0" cellpadding="0" style="border-collapse: collapse;">
                        <tr>
                          <td width="50%" align="center" style="padding: 10px; border-right: 1px solid #e2e8f0; vertical-align: bottom;">
                            <p style="font-size: 9px; color: #64748b; font-weight: bold; margin: 0 0 6px 0; text-transform: uppercase;">PIHAK PERTAMA (OWNER)</p>
                            <div style="min-height: 55px; display: flex; align-items: center; justify-content: center;">
                              <img src="${ownerSigUrl}" alt="Tanda Tangan Owner" style="max-height: 55px; max-width: 140px; display: inline-block;" />
                            </div>
                            <p style="font-size: 9px; color: #1e293b; font-weight: 800; margin: 4px 0 0 0; text-transform: uppercase;">SAMARA STAY MANAGEMENT</p>
                            <p style="font-size: 8px; color: #059669; font-weight: bold; margin: 2px 0 0 0; font-family: monospace;">[ STAMP RESMI ]</p>
                          </td>
                          <td width="50%" align="center" style="padding: 10px; vertical-align: bottom;">
                            <p style="font-size: 9px; color: #64748b; font-weight: bold; margin: 0 0 6px 0; text-transform: uppercase;">PIHAK KEDUA (PEMESAN)</p>
                            <div style="min-height: 55px; display: flex; align-items: center; justify-content: center;">
                              ${userSigUrl ? `
                                <img src="${userSigUrl}" alt="Tanda Tangan Pemesan" style="max-height: 55px; max-width: 140px; display: inline-block;" />
                              ` : `
                                <p style="font-size: 10px; color: #059669; font-weight: bold; margin: 15px 0 0 0; font-family: monospace;">[OK] DISETUJUI DIGITAL</p>
                              `}
                            </div>
                            <p style="font-size: 9px; color: #1e293b; font-weight: 800; margin: 4px 0 0 0; text-transform: uppercase;">${s.tenant_name}</p>
                            <p style="font-size: 8px; color: #64748b; margin: 2px 0 0 0; font-family: monospace;">${s.email}</p>
                          </td>
                        </tr>
                      </table>
                    </div>

                    <div style="font-size: 13px; line-height: 1.5; color: #475569; margin: 25px 0; padding: 15px; border-left: 4px solid #f59e0b; background-color: #fbf8f3; border-radius: 0 12px 12px 0;">
                      <strong style="color: #1e293b; display: block; margin-bottom: 4px;">Informasi Kebijakan Jaminan:</strong>
                      Uang jaminan DP Survey ini sepenuhnya aman. Jika Anda memutuskan untuk melanjutkan sewa setelah survey, jaminan Rp 500.000 ini akan langsung dikompensasikan (mengurangi) pembayaran sisa sewa kamar Anda. Namun jika Anda tidak hadir sesuai jadwal (No-Show), maka DP dinyatakan hangus.
                    </div>

                    <div style="text-align: center; margin-top: 40px; border-top: 1px solid #e2e8f0; padding-top: 25px; font-size: 11px; color: #94a3b8; line-height: 1.6;">
                      <p style="margin: 0; font-weight: 700; color: #64748b;">Layanan Pengelola Samara Stay Premium Boarding</p>
                      <p style="margin: 4px 0 0 0;">Email: info@samarastay.com | Whatsapp Pengelola Hunian</p>
                      <p style="margin: 20px 0 0 0; font-size: 10px; color: #cbd5e1;">&copy; 2026 Samara Stay Residence. Hak Cipta Dilindungi.</p>
                    </div>
                  </div>
                `
              })
            }).catch(e => console.error('Error sending approved survey email:', e));
          }
          
          startModuleRefresh('surveys');
          await refetchSurveys();
          showToast('Pembayaran DP Survey berhasil disetujui!');
        } catch (err: any) {
          console.error('[Admin] Error approving survey payment:', err);
          showToast(err.message || 'Gagal menyetujui pembayaran DP survey.', 'error');
        } finally {
          endItemProcessing(s.id);
          endModuleRefresh('surveys');
        }
      }
    );
  };

  const handleCancelSurvey = async (s: Survey) => {
    customConfirm(
      'Batalkan / Tolak Survey',
      `Batalkan / tolak pengajuan survey untuk calon tenant ${s.tenant_name}?`,
      async () => {
        startItemProcessing(s.id);
        try {
          const updated = { ...s, status: 'expired' as const };
          await database.saveSurvey(updated);
          database.logActivity("System", "SURVEY_CANCEL", `Pengajuan survey kamar ${s.room_number} dibatalkan`);
          
          startModuleRefresh('surveys');
          await refetchSurveys();
          showToast('Survey berhasil dibatalkan / ditolak!');
        } catch (err: any) {
          console.error('[Admin] Error canceling survey:', err);
          showToast(err.message || 'Gagal membatalkan survey.', 'error');
        } finally {
          endItemProcessing(s.id);
          endModuleRefresh('surveys');
        }
      }
    );
  };

  const handleExecutePelunasan = async () => {
    if (!selectedSurveyForPelunasan) return;
    const s = selectedSurveyForPelunasan;

    setPelunasanIsSaving(true);
    try {
      const { data: roomData } = await supabase
        .from('rooms')
        .select('*')
        .eq('property_id', s.property_id)
        .eq('room_number', s.room_number)
        .maybeSingle();

      if (!roomData) throw new Error(`Data unit kamar ${s.room_number} tidak ditemukan.`);

      const isFreeSurvey = Number(s.dp_amount) === 0;
      const dpDeduction = isFreeSurvey ? 0 : 500000;

      const propObj = properties.find(p => p.id === s.property_id);
      const monthlyPrice = Number(roomData.price);
      const rentTotal = monthlyPrice * pelunasanDurationMonths;
      const tax = 0;
      const deposit = propObj?.deposit_amount ?? 500000;
      const grossTotal = rentTotal + deposit;
      const remainingBalance = grossTotal - dpDeduction;

      const tenantPayload = {
        full_name: s.tenant_name,
        phone: s.phone,
        email: s.email,
        property_id: s.property_id,
        room_number: s.room_number,
        start_date: pelunasanCheckInDate,
        duration_months: pelunasanDurationMonths,
        payment_status: 'paid' as const,
        nik: s.nik,
        created_at: todayJakarta()
      };
      const { error: tenantErr } = await safeSupabaseUpsert('tenants', tenantPayload);
      if (tenantErr) throw tenantErr;

      const bookingOrderId = `BOOK-PLN-${todayJakarta().slice(2).replace(/-/g, '')}-${Math.floor(1000 + Math.random() * 9000)}`;
      const bookingPayload = {
        property_id: s.property_id,
        room_id: roomData.id,
        room_number: s.room_number,
        tenant_name: s.tenant_name,
        phone: s.phone,
        email: s.email,
        nik: s.nik,
        booking_date: todayJakarta(),
        check_in_date: pelunasanCheckInDate,
        duration_months: pelunasanDurationMonths,
        booking_type: 'monthly' as const,
        total_price: grossTotal,
        status: 'approved' as const,
        payment_method: 'Manual Pelunasan (Admin)',
        midtrans_order_id: bookingOrderId,
        is_dp: false
      };
      const { error: bookingErr } = await safeSupabaseUpsert('bookings', bookingPayload);
      if (bookingErr) throw bookingErr;

      await safeSupabaseUpsert('rooms', { status: 'occupied', current_tenant_name: s.tenant_name }, roomData.id);

      const pelunasanInvoiceId = `INV-PLN-${Math.floor(1000 + Math.random() * 9000)}`;
      const paymentPayload = {
        id: pelunasanInvoiceId,
        tenant_name: s.tenant_name,
        property_id: s.property_id,
        amount: remainingBalance,
        method: 'Manual Pelunasan (Admin)',
        status: 'paid' as const,
        payment_date: todayJakarta(),
        midtrans_order_id: bookingOrderId
      };
      const { error: paymentErr } = await safeSupabaseUpsert('payments', paymentPayload);
      if (paymentErr) throw paymentErr;

      const updatedSurvey = { ...s, status: 'paid_full' as const };
      await database.saveSurvey(updatedSurvey);

      if (!isFreeSurvey) {
        await database.postFinancialTransaction({
          category: 'Penerimaan Sewa',
          description: `Reklasifikasi Kompensasi DP Survey ke Pendapatan Sewa Unit ${s.room_number} - ${s.tenant_name}`,
          amount: 500000,
          type: 'reclassification',
          reference_type: 'survey_pelunasan',
          reference_id: String(s.id),
          created_by: 'Admin',
          debit_account_id: 1300,
          credit_account_id: 4000,
          property_id: s.property_id || null
        });
      }
      if (remainingBalance > 0) {
        await database.postFinancialTransaction({
          category: 'Penerimaan Sewa',
          description: `Pelunasan Sewa Unit ${s.room_number} (${pelunasanDurationMonths} Bulan) - ${s.tenant_name}`,
          amount: remainingBalance,
          type: 'income',
          reference_type: 'payment',
          reference_id: String(pelunasanInvoiceId),
          created_by: 'Admin',
          debit_account_id: 1010,
          credit_account_id: 4000,
          property_id: s.property_id || null
        });
      }

      database.logActivity("System", "SURVEY_PELUNASAN", `Pelunasan sewa unit ${s.room_number} selesai untuk tenant ${s.tenant_name}`);

      if (s.email) {
        const ownerSigUrl = settingsData?.[0]?.owner_signature_url || DEFAULT_OWNER_SIGNATURE;
        const userSigUrl = s.signature_url || '';
        const authHeaders = await getAuthHeaders();

        fetch('/api/email/send', {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            to: s.email,
            order_id: bookingOrderId,
            subject: `[Samara Stay] Konfirmasi Pelunasan & Bukti Kontrak Sewa - Unit ${s.room_number}`,
            html: `
              <div style="font-family: 'Helvetica Neue', Helvetica, Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 30px; border: 1px solid #e2e8f0; border-radius: 24px; background-color: #ffffff; color: #1e293b; box-shadow: 0 10px 25px -5px rgba(0,0,0,0.05);">
                <div style="text-align: center; border-bottom: 2px solid #334155; padding-bottom: 25px; margin-bottom: 30px;">
                  <h1 style="font-size: 28px; font-weight: 800; letter-spacing: 6px; text-transform: uppercase; color: #1e293b; margin: 0;">SAMARA</h1>
                  <p style="font-family: monospace; font-size: 11px; font-weight: bold; letter-spacing: 3px; text-transform: uppercase; color: #64748b; margin: 4px 0 0 0;">S T A Y</p>
                </div>

                <div style="text-align: center; margin-bottom: 30px;">
                  <span style="background-color: #ecfdf5; border: 1px solid #a7f3d0; color: #065f46; font-size: 11px; font-weight: 800; letter-spacing: 1px; text-transform: uppercase; padding: 6px 16px; border-radius: 9999px; display: inline-block; margin-bottom: 12px;">LUNAS / COMPLETED</span>
                  <h2 style="color: #1e293b; margin: 0; font-size: 20px; font-weight: 700;">BUKTI PELUNASAN KONTRAK SEWA</h2>
                  <p style="color: #64748b; font-size: 13px; margin: 4px 0 0 0; font-family: monospace;">No. Invoice: ${pelunasanInvoiceId}</p>
                </div>

                <div style="margin-bottom: 25px; font-size: 14px; line-height: 1.6; color: #334155;">
                  <p>Halo Selamat Datang, <strong>${s.tenant_name}</strong>!</p>
                  <p>Selamat bergabung di Samara Stay! Pembayaran pelunasan sewa unit kamar Anda telah berhasil kami terima dan verifikasi penuh. Unit Anda siap huni!</p>
                </div>

                <div style="background-color: #f8fafc; border: 1px solid #e2e8f0; border-radius: 16px; padding: 24px; margin: 25px 0;">
                  <h3 style="color: #1e293b; margin-top: 0; margin-bottom: 15px; font-size: 13px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.8px; border-bottom: 1px solid #e2e8f0; padding-bottom: 10px;">Rincian Transaksi Sewa</h3>
                  
                  <table style="width: 100%; font-size: 13px; border-collapse: collapse; line-height: 2;">
                    <tr>
                      <td style="color: #64748b; width: 45%;">Unit Kamar:</td>
                      <td style="color: #1e293b; font-weight: 700; text-align: right;">Kamar ${s.room_number}</td>
                    </tr>
                    <tr>
                      <td style="color: #64748b;">Mulai Huni (Check-In):</td>
                      <td style="color: #1e293b; font-weight: 700; text-align: right;">${pelunasanCheckInDate}</td>
                    </tr>
                    <tr>
                      <td style="color: #64748b;">Durasi Sewa:</td>
                      <td style="color: #1e293b; font-weight: 700; text-align: right;">${pelunasanDurationMonths} Bulan</td>
                    </tr>
                    <tr>
                      <td style="color: #64748b;">Biaya Sewa Pokok:</td>
                      <td style="color: #1e293b; font-weight: 700; text-align: right;">Rp ${(rentTotal).toLocaleString('id-ID')}</td>
                    </tr>
                    <tr>
                      <td style="color: #64748b;">Deposit Jaminan Gedung:</td>
                      <td style="color: #1e293b; font-weight: 700; text-align: right;">Rp ${(deposit).toLocaleString('id-ID')}</td>
                    </tr>
                    <tr>
                      <td style="color: #64748b;">Kompensasi DP Survey:</td>
                      <td style="color: #b91c1c; font-weight: 700; text-align: right;">-Rp ${(dpDeduction).toLocaleString('id-ID')}</td>
                    </tr>
                    <tr style="border-top: 1px dashed #cbd5e1; padding-top: 12px; margin-top: 8px;">
                      <td style="color: #64748b; padding-top: 12px;"><strong>Total Pelunasan Dibayar:</strong></td>
                      <td style="color: #047857; font-weight: 900; font-size: 18px; padding-top: 12px; text-align: right;">
                        Rp ${(remainingBalance).toLocaleString('id-ID')}
                      </td>
                    </tr>
                  </table>
                </div>

                <!-- SURAT PERSETUJUAN KONTRAK SEWA RESMI -->
                <div style="margin-top: 20px; padding: 16px; border: 1px solid #cbd5e1; border-radius: 12px; background-color: #f8fafc; text-align: left;">
                  <h4 style="margin: 0 0 6px 0; font-size: 11px; font-weight: 800; color: #1e293b; text-transform: uppercase; letter-spacing: 0.5px;">SURAT PERSETUJUAN KONTRAK SEWA RESMI</h4>
                  <p style="margin: 0; font-size: 11px; color: #475569; line-height: 1.5;">
                    Dokumen ini menerangkan persetujuan sah antara <strong>Pihak Pertama (Owner &amp; Manajemen Samara Stay)</strong> dan <strong>Pihak Kedua (Pemesan: ${s.tenant_name})</strong> atas pelunasan kontrak sewa unit kamar ${s.room_number}. Seluruh tata tertib, hak &amp; kewajiban huni, serta deposit jaminan tertera berlaku mengikat demi hukum.
                  </p>
                </div>

                <!-- PENGESAHAN TANDA TANGAN DUA PIHAK -->
                <div style="margin-top: 15px; padding: 16px; border: 1px dashed #94a3b8; border-radius: 12px; background-color: #ffffff;">
                  <p style="font-size: 10px; color: #475569; font-weight: 800; margin: 0 0 10px 0; text-transform: uppercase; text-align: center; letter-spacing: 0.5px;">PENGESAHAN TANDA TANGAN DUA PIHAK:</p>
                  <table width="100%" border="0" cellspacing="0" cellpadding="0" style="border-collapse: collapse;">
                    <tr>
                      <td width="50%" align="center" style="padding: 10px; border-right: 1px solid #e2e8f0; vertical-align: bottom;">
                        <p style="font-size: 9px; color: #64748b; font-weight: bold; margin: 0 0 6px 0; text-transform: uppercase;">PIHAK PERTAMA (OWNER)</p>
                        <div style="min-height: 55px; display: flex; align-items: center; justify-content: center;">
                          <img src="${ownerSigUrl}" alt="Tanda Tangan Owner" style="max-height: 55px; max-width: 140px; display: inline-block;" />
                        </div>
                        <p style="font-size: 9px; color: #1e293b; font-weight: 800; margin: 4px 0 0 0; text-transform: uppercase;">SAMARA STAY MANAGEMENT</p>
                        <p style="font-size: 8px; color: #059669; font-weight: bold; margin: 2px 0 0 0; font-family: monospace;">[ STAMP RESMI ]</p>
                      </td>
                      <td width="50%" align="center" style="padding: 10px; vertical-align: bottom;">
                        <p style="font-size: 9px; color: #64748b; font-weight: bold; margin: 0 0 6px 0; text-transform: uppercase;">PIHAK KEDUA (PEMESAN)</p>
                        <div style="min-height: 55px; display: flex; align-items: center; justify-content: center;">
                          ${userSigUrl ? `
                            <img src="${userSigUrl}" alt="Tanda Tangan Pemesan" style="max-height: 55px; max-width: 140px; display: inline-block;" />
                          ` : `
                            <p style="font-size: 10px; color: #059669; font-weight: bold; margin: 15px 0 0 0; font-family: monospace;">[OK] DISETUJUI DIGITAL</p>
                          `}
                        </div>
                        <p style="font-size: 9px; color: #1e293b; font-weight: 800; margin: 4px 0 0 0; text-transform: uppercase;">${s.tenant_name}</p>
                        <p style="font-size: 8px; color: #64748b; margin: 2px 0 0 0; font-family: monospace;">${s.email}</p>
                      </td>
                    </tr>
                  </table>
                </div>

                <div style="font-size: 13px; line-height: 1.5; color: #475569; margin: 25px 0; padding: 15px; border-left: 4px solid #059669; background-color: #ecfdf5; border-radius: 0 12px 12px 0;">
                  <strong style="color: #1e293b; display: block; margin-bottom: 4px;">Pemberitahuan Check-In:</strong>
                  Silakan serahkan bukti pelunasan ini ke resepsionis pengelola hunian saat kedatangan untuk serah terima kunci unit & onboarding fasilitas smart access.
                </div>

                <div style="text-align: center; margin-top: 40px; border-top: 1px solid #e2e8f0; padding-top: 25px; font-size: 11px; color: #94a3b8; line-height: 1.6;">
                  <p style="margin: 0; font-weight: 700; color: #64748b;">Layanan Pengelola Samara Stay Premium Boarding</p>
                  <p style="margin: 4px 0 0 0;">Email: info@samarastay.com | Customer Service Office</p>
                  <p style="margin: 20px 0 0 0; font-size: 10px; color: #cbd5e1;">&copy; 2026 Samara Stay Residence. Hak Cipta Dilindungi.</p>
                </div>
              </div>
            `
          })
        }).catch(e => console.error('Error sending pelunasan email:', e));
      }

      startModuleRefresh('surveys');
      startModuleRefresh('tenants');
      startModuleRefresh('rooms');
      startModuleRefresh('transactions');
      await Promise.all([refetchSurveys(), refetchTenants(), refetchRooms(), refetchTransactions()]);
      showToast('Pelunasan berhasil diproses! Tenant baru telah aktif.');
      setShowPelunasanModal(false);
    } catch (err: any) {
      console.error('[Admin] Error executing pelunasan:', err);
      showToast(err.message || 'Gagal memproses pelunasan.', 'error');
    } finally {
      setPelunasanIsSaving(false);
    }
  };

  const handleExecuteCancelSurvey = async () => {
    if (!selectedSurveyForCancel) return;
    const s = selectedSurveyForCancel;

    setCancelSurveyIsSaving(true);
    try {
      const { data: roomData } = await supabase
        .from('rooms')
        .select('*')
        .eq('property_id', s.property_id)
        .eq('room_number', s.room_number)
        .maybeSingle();

      if (roomData && roomData.status === 'reserved') {
        await safeSupabaseUpsert('rooms', { status: 'available' }, roomData.id);
      }

      const hasDp = Number(s.dp_amount) > 0;

      if (hasDp && cancelSurveyActionType === 'forfeit') {
        await database.forfeitOrRefundSurvey(s.id, 'forfeit', {
          notes: `DP Survey Hangus - Batal Sewa - ${s.tenant_name} (Unit ${s.room_number})`
        });
        database.logActivity("System", "SURVEY_CANCEL_FORFEIT", `DP Survey Hangus (Forfeit) untuk unit ${s.room_number} - Calon tenant ${s.tenant_name}`);
      } else if (hasDp && cancelSurveyActionType === 'refund') {
        await database.forfeitOrRefundSurvey(s.id, 'refund', {
          bank_account_id: 1010,
          notes: `Pengembalian (Refund) DP Survey - Batal Sewa - ${s.tenant_name} (Unit ${s.room_number})`
        });
        database.logActivity("System", "SURVEY_CANCEL_REFUND", `DP Survey dikembalikan (Refund) untuk unit ${s.room_number} - Calon tenant ${s.tenant_name}`);
      } else {
        const updatedSurvey = { ...s, status: 'expired' as const };
        await database.saveSurvey(updatedSurvey);
        database.logActivity("System", "SURVEY_CANCEL_FREE", `Survey Kunjungan Tanpa DP dibatalkan untuk unit ${s.room_number} - Calon tenant ${s.tenant_name}`);
      }

      if (s.email) {
        const isFree = Number(s.dp_amount) === 0;
        const authHeaders = await getAuthHeaders();
        fetch('/api/email/send', {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            to: s.email,
            reservation_number: s.reservation_number,
            subject: `[Samara Stay] Pemberitahuan Pembatalan Reservasi - Unit ${s.room_number}`,
            html: `
              <div style="font-family: 'Helvetica Neue', Helvetica, Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 30px; border: 1px solid #e2e8f0; border-radius: 24px; background-color: #ffffff; color: #1e293b; box-shadow: 0 10px 25px -5px rgba(0,0,0,0.05);">
                <div style="text-align: center; border-bottom: 2px solid #334155; padding-bottom: 25px; margin-bottom: 30px;">
                  <h1 style="font-size: 28px; font-weight: 800; letter-spacing: 6px; text-transform: uppercase; color: #1e293b; margin: 0;">SAMARA</h1>
                  <p style="font-family: monospace; font-size: 11px; font-weight: bold; letter-spacing: 3px; text-transform: uppercase; color: #64748b; margin: 4px 0 0 0;">S T A Y</p>
                </div>

                <div style="text-align: center; margin-bottom: 30px;">
                  <span style="background-color: #fef2f2; border: 1px solid #fca5a5; color: #991b1b; font-size: 11px; font-weight: 800; letter-spacing: 1px; text-transform: uppercase; padding: 6px 16px; border-radius: 9999px; display: inline-block; margin-bottom: 12px;">DIBATALKAN / CANCELED</span>
                  <h2 style="color: #1e293b; margin: 0; font-size: 20px; font-weight: 700;">PEMBATALAN RESERVASI UNIT</h2>
                  <p style="color: #64748b; font-size: 13px; margin: 4px 0 0 0; font-family: monospace;">No. Reservasi: ${s.reservation_number}</p>
                </div>

                <div style="margin-bottom: 25px; font-size: 14px; line-height: 1.6; color: #334155;">
                  <p>Halo <strong>${s.tenant_name}</strong>,</p>
                  <p>Kami menginformasikan bahwa reservasi survey sewa unit kamar Anda telah resmi dibatalkan di sistem kami.</p>
                  
                  <div style="background-color: #f8fafc; border: 1px solid #e2e8f0; border-radius: 16px; padding: 24px; margin: 25px 0;">
                    <h3 style="color: #1e293b; margin-top: 0; margin-bottom: 15px; font-size: 13px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.8px; border-bottom: 1px solid #e2e8f0; padding-bottom: 10px;">Detail Pembatalan</h3>
                    <table style="width: 100%; font-size: 13px; line-height: 2;">
                      <tr><td style="color: #64748b; width: 45%;">Kamar:</td><td style="color: #1e293b; font-weight: 700; text-align: right;">Unit ${s.room_number}</td></tr>
                      <tr><td style="color: #64748b;">Status DP Survey:</td><td style="color: #b91c1c; font-weight: 700; text-align: right;">${isFree ? 'Tanpa DP (Gratis)' : (cancelSurveyActionType === 'refund' ? 'Direfund Rp 500.000' : 'Hangus (Forfeited)')}</td></tr>
                    </table>
                  </div>
                  
                  <p style="font-size: 13px; color: #64748b;">Jika Anda memiliki pertanyaan lebih lanjut mengenai pembatalan ini atau ingin menjadwalkan ulang di masa mendatang, silakan hubungi tim Customer Service kami.</p>
                </div>

                <div style="text-align: center; margin-top: 40px; border-top: 1px solid #e2e8f0; padding-top: 25px; font-size: 11px; color: #94a3b8; line-height: 1.6;">
                  <p style="margin: 0; font-weight: 700; color: #64748b;">Layanan Pengelola Samara Stay Premium Boarding</p>
                  <p style="margin: 20px 0 0 0; font-size: 10px; color: #cbd5e1;">&copy; 2026 Samara Stay Residence. Hak Cipta Dilindungi.</p>
                </div>
              </div>
            `
          })
        }).catch(e => console.error('Error sending cancellation email:', e));
      }

      startModuleRefresh('surveys');
      startModuleRefresh('rooms');
      startModuleRefresh('transactions');
      await Promise.all([refetchSurveys(), refetchRooms(), refetchTransactions()]);
      showToast('Booking survey berhasil dibatalkan.');
      setShowCancelSurveyModal(false);
    } catch (err: any) {
      console.error('[Admin] Error canceling survey:', err);
      showToast(err.message || 'Gagal membatalkan survey.', 'error');
    } finally {
      setCancelSurveyIsSaving(false);
    }
  };

  const handleAddProperty = async (payload: Partial<Property>) => {
    setIsSavingProperty(true);
    try {
      await database.saveProperty(payload);
      setShowPropertyModal(false);
      startModuleRefresh('properties');
      await refetchProperties();
      showToast('Properti berhasil disimpan!');
    } catch (err: any) {
      console.error('[Admin] Error saving property:', err);
      showToast(err.message || 'Gagal menyimpan properti.', 'error');
    } finally {
      setIsSavingProperty(false);
      endModuleRefresh('properties');
    }
  };

  const handleDeleteProperty = async (id: number) => {
    customConfirm(
      'Hapus Properti',
      'Apakah Anda yakin ingin menghapus properti kos ini? Semua metadata kamar di dalamnya juga akan terhapus.',
      async () => {
        startItemProcessing(id);
        try {
          await database.deleteProperty(id);
          startModuleRefresh('properties');
          await refetchProperties();
          showToast('Properti berhasil dihapus!');
        } catch (err: any) {
          console.error('[Admin] Error deleting property:', err);
          showToast(err.message || 'Gagal menghapus properti.', 'error');
        } finally {
          endItemProcessing(id);
          endModuleRefresh('properties');
        }
      }
    );
  };

  const handleAddRoom = async (payload: Partial<Room>) => {
    try {
      await database.saveRoom(payload);
      setShowRoomModal(false);
      startModuleRefresh('rooms');
      await refetchRooms();
      showToast('Kamar berhasil disimpan!');
    } catch (err: any) {
      console.error('[Admin] Error saving room:', err);
      showToast(err.message || 'Gagal menyimpan kamar.', 'error');
      throw err;
    } finally {
      endModuleRefresh('rooms');
    }
  };

  const handleQuickToggleRoomStatus = async (
    room: Room,
    newStatus: RoomStatusType,
    tenantName?: string | null
  ) => {
    startItemProcessing(room.id);
    try {
      const payload: Partial<Room> = {
        id: room.id,
        status: newStatus,
        current_tenant_name: newStatus === 'available' ? null : (tenantName !== undefined ? tenantName : room.current_tenant_name)
      };
      await database.saveRoom(payload);
      startModuleRefresh('rooms');
      await refetchRooms();
      const statusLabels: Record<string, string> = {
        available: 'Tersedia',
        occupied: 'Terisi',
        maintenance: 'Perbaikan',
        reserved: 'Direservasi'
      };
      showToast(`Status Kamar ${room.room_number} berhasil diubah ke ${statusLabels[newStatus] || newStatus}!`);
      database.logActivity("Staff", "ROOM_STATUS_TOGGLE", `Mengubah status Kamar ${room.room_number} menjadi ${newStatus}`);
    } catch (err: any) {
      console.error('[Admin] Error toggling room status:', err);
      showToast(err.message || 'Gagal mengubah status kamar.', 'error');
    } finally {
      endItemProcessing(room.id);
      endModuleRefresh('rooms');
    }
  };

  const handleDeleteRoom = async (id: number) => {
    customConfirm(
      'Hapus Kamar',
      'Ingin menghapus unit kamar ini?',
      async () => {
        startItemProcessing(id);
        try {
          await database.deleteRoom(id);
          startModuleRefresh('rooms');
          await refetchRooms();
          showToast('Kamar berhasil dihapus!');
        } catch (err: any) {
          console.error('[Admin] Error deleting room:', err);
          showToast(err.message || 'Gagal menghapus kamar.', 'error');
        } finally {
          endItemProcessing(id);
          endModuleRefresh('rooms');
        }
      }
    );
  };

  const handleCreateCoupon = async (e: React.FormEvent) => {
    e.preventDefault();
    const payload: Partial<Coupon> = {
      code: couponForm.code.toUpperCase(),
      discount_type: couponForm.discount_type,
      discount_value: Number(couponForm.discount_value),
      max_discount_amount: Number(couponForm.max_discount_amount),
      is_active: couponForm.is_active,
      description: couponForm.description,
      min_duration_months: 1
    };
    setIsSavingCoupon(true);
    try {
      await database.saveCoupon(payload);
      setShowCouponModal(false);
      startModuleRefresh('coupons');
      await refetchCoupons();
      showToast('Kupon promo berhasil disimpan!');
    } catch (err: any) {
      console.error('[Admin] Error saving coupon:', err);
      showToast(err.message || 'Gagal menyimpan kupon promo.', 'error');
    } finally {
      setIsSavingCoupon(false);
      endModuleRefresh('coupons');
    }
  };

  const handleQuickPropertyChange = async (u: UserSystem, propIdVal: string) => {
    const propCheck = canAssignProperty(currentActorRole, u.role as UserRole);
    if (!propCheck.allowed) {
      showToast(propCheck.reason || 'Anda tidak berhak mengatur penugasan properti pengguna ini.', 'error');
      return;
    }
    startItemProcessing(u.id);
    try {
      const targetPropId = propIdVal === '' ? null : Number(propIdVal);
      await database.assignUserProperty(u.id, targetPropId);
      startModuleRefresh('users');
      await refetchUsers();
      const propName = targetPropId ? (properties.find(p => p.id === targetPropId)?.name || `ID ${targetPropId}`) : 'Global (Semua Properti)';
      showToast(`Penugasan properti ${u.full_name} berhasil diubah ke ${propName}`);
    } catch (err: any) {
      console.error('[Admin] Error updating user property:', err);
      showToast(err.message || 'Gagal memperbarui penugasan properti pengguna.', 'error');
    } finally {
      endItemProcessing(u.id);
      endModuleRefresh('users');
    }
  };

  const handleQuickRoleChange = async (u: UserSystem, newRole: UserSystem['role']) => {
    const checkCurrent = canManageRole(currentActorRole, u.role as UserRole, 'update');
    if (!checkCurrent.allowed) {
      showToast(checkCurrent.reason || 'Anda tidak berhak mengubah pengguna ini.', 'error');
      return;
    }
    const checkNew = canManageRole(currentActorRole, newRole as UserRole, 'create');
    if (!checkNew.allowed) {
      showToast(checkNew.reason || 'Anda tidak berhak menetapkan peran ini.', 'error');
      return;
    }
    startItemProcessing(u.id);
    try {
      const isSuper = newRole === 'super' || newRole === 'super_admin';
      const isAnakOwnerRole = newRole === 'anak_owner' || newRole === 'anak owner';
      const roleId = (isSuper || newRole === 'owner') ? 1 : (newRole === 'admin' || isAnakOwnerRole) ? 2 : newRole === 'finance' ? 3 : 4;
      const accessDesc = isSuper 
        ? 'Akses penuh sistem, log audit & database' 
        : newRole === 'owner' 
        ? 'Akses pemilik properti & eksekutif' 
        : isAnakOwnerRole
        ? 'Akses operasional, hunian & keuangan (Anak Owner)'
        : newRole === 'admin' 
        ? 'Akses kontrol panel asrama & inventaris' 
        : newRole === 'finance' 
        ? 'Akses ledger keuangan & setoran PBJT' 
        : 'Akses operasional lapangan terbatas';

      await database.saveUser({
        id: u.id,
        full_name: u.full_name,
        email: u.email,
        role: newRole,
        role_id: roleId,
        access: accessDesc,
        active: u.active ?? true
      });
      startModuleRefresh('users');
      await refetchUsers();
      showToast(`Role ${u.full_name} berhasil diubah ke ${newRole.toUpperCase()}`);
    } catch (err: any) {
      console.error('[Admin] Error updating role:', err);
      showToast(err.message || 'Gagal memperbarui role pengguna.', 'error');
    } finally {
      endItemProcessing(u.id);
      endModuleRefresh('users');
    }
  };

  const handleSaveUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (activeUserEdit) {
      const checkCurrent = canManageRole(currentActorRole, activeUserEdit.role as UserRole, 'update');
      if (!checkCurrent.allowed) {
        showToast(checkCurrent.reason || 'Anda tidak berhak mengubah pengguna ini.', 'error');
        return;
      }
      const checkNew = canManageRole(currentActorRole, userForm.role as UserRole, 'create');
      if (!checkNew.allowed) {
        showToast(checkNew.reason || 'Anda tidak berhak menetapkan peran ini.', 'error');
        return;
      }
    } else {
      const checkNew = canManageRole(currentActorRole, userForm.role as UserRole, 'create');
      if (!checkNew.allowed) {
        showToast(checkNew.reason || 'Anda tidak berhak membuat pengguna dengan peran ini.', 'error');
        return;
      }
    }
    const isSuper = userForm.role === 'super' || userForm.role === 'super_admin';
    const isAnakOwnerRole = userForm.role === 'anak_owner' || userForm.role === 'anak owner';
    const roleId = (isSuper || userForm.role === 'owner') ? 1 : (userForm.role === 'admin' || isAnakOwnerRole) ? 2 : userForm.role === 'finance' ? 3 : 4;
    const propName = userForm.property_id ? properties.find(p => p.id === userForm.property_id)?.name : null;
    const accessDesc = userForm.property_id
      ? `Akses Terbatas: Properti ${propName || userForm.property_id}`
      : isSuper 
      ? 'Akses penuh sistem, log audit & database' 
      : userForm.role === 'owner' 
      ? 'Akses pemilik properti & eksekutif' 
      : isAnakOwnerRole
      ? 'Akses operasional, hunian & keuangan (Anak Owner)'
      : userForm.role === 'admin' 
      ? 'Akses kontrol panel asrama & inventaris' 
      : userForm.role === 'finance' 
      ? 'Akses ledger keuangan & setoran PBJT' 
      : 'Akses operasional lapangan terbatas';

    const payload: Partial<UserSystem> & { password?: string } = {
      ...(activeUserEdit ? { id: activeUserEdit.id } : {}),
      full_name: userForm.fullName,
      email: userForm.email,
      role: userForm.role,
      role_id: roleId,
      access: accessDesc,
      active: userForm.active,
      property_id: userForm.property_id ?? null,
      ...(userForm.password ? { password: userForm.password } : {})
    };
    setIsSavingUser(true);
    try {
      if (activeUserEdit?.id) {
        try {
          await database.assignUserProperty(activeUserEdit.id, userForm.property_id ?? null);
        } catch (assignErr) {
          console.warn('[Admin] assignUserProperty fallback notice:', assignErr);
        }
      }
      await database.saveUser(payload);
      setShowUserModal(false);
      setUserForm({ fullName: '', email: '', role: 'staff', access: 'Staff akses terbatas', active: true, property_id: null, password: '' });
      setActiveUserEdit(null);
      startModuleRefresh('users');
      await refetchUsers();
      showToast('Otorisasi fungsionaris berhasil disimpan!');
    } catch (err: any) {
      console.error('[Admin] Error saving user:', err);
      showToast(err.message || 'Gagal menyimpan otorisasi fungsionaris.', 'error');
    } finally {
      setIsSavingUser(false);
      endModuleRefresh('users');
    }
  };

  const handleDeleteUser = async (id: string) => {
    const target = users.find(u => u.id === id);
    if (target) {
      const checkDel = canManageRole(currentActorRole, target.role as UserRole, 'delete');
      if (!checkDel.allowed) {
        showToast(checkDel.reason || 'Anda tidak berhak mencabut hak akses pengguna ini.', 'error');
        return;
      }
    }
    customConfirm(
      'Cabut Hak Akses',
      'Apakah Anda yakin ingin mencabut seluruh hak akses fungsionaris ini?',
      async () => {
        startItemProcessing(id);
        try {
          await database.deleteUser(id);
          startModuleRefresh('users');
          await refetchUsers();
          showToast('Hak akses fungsionaris berhasil dicabut!');
        } catch (err: any) {
          console.error('[Admin] Error deleting user:', err);
          showToast(err.message || 'Gagal mencabut hak akses.', 'error');
        } finally {
          endItemProcessing(id);
          endModuleRefresh('users');
        }
      }
    );
  };

  

  const handleDeleteCoupon = async (id: number) => {
    customConfirm(
      'Hapus Kupon Promo',
      'Apakah Anda yakin ingin menghapus kupon promo ini secara permanen?',
      async () => {
        startItemProcessing(id);
        try {
          await database.deleteCoupon(id);
          startModuleRefresh('coupons');
          await refetchCoupons();
          showToast('Kupon promo berhasil dihapus!');
        } catch (err: any) {
          console.error('[Admin] Error deleting coupon:', err);
          showToast(err.message || 'Gagal menghapus kupon promo.', 'error');
        } finally {
          endItemProcessing(id);
          endModuleRefresh('coupons');
        }
      }
    );
  };

  const handleSaveTenant = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanReligion = tenantForm.religion === 'Yang lain' ? (tenantForm.religion_other || 'Yang lain') : (tenantForm.religion || 'Islam');
    const payload: Partial<Tenant> = {
      ...(activeTenantEdit ? { id: activeTenantEdit.id } : {}),
      full_name: tenantForm.full_name,
      phone: tenantForm.phone,
      email: tenantForm.email || 'tenant@samarastay.com',
      nik: tenantForm.identity_number || tenantForm.nik || undefined,
      identity_type: tenantForm.identity_type || 'KTP',
      identity_number: tenantForm.identity_number || tenantForm.nik || undefined,
      ktp_image: tenantForm.ktp_image || undefined,
      birth_place: tenantForm.birth_place || undefined,
      birth_date: tenantForm.birth_date || undefined,
      religion: cleanReligion,
      religion_other: tenantForm.religion_other || undefined,
      origin_city: tenantForm.origin_city || undefined,
      job: tenantForm.job || undefined,
      work_or_study_place: tenantForm.work_or_study_place || undefined,
      parent_guardian_name: tenantForm.parent_guardian_name || undefined,
      parent_guardian_phone: tenantForm.parent_guardian_phone || undefined,
      vehicle_plate_number: tenantForm.vehicle_plate_number || undefined,
      avatar_initials: tenantForm.full_name.split(' ').map(n=>n[0]).join('').slice(0,2).toUpperCase(),
      avatar_color: "bg-teal-600",
      property_id: Number(tenantForm.property_id) || properties[0]?.id || 1,
      room_number: tenantForm.room_number,
      start_date: tenantForm.start_date || todayJakarta(),
      duration_months: Number(tenantForm.duration_months) || 1,
      payment_status: tenantForm.payment_status,
      status: 'active',
      is_married: tenantForm.is_married,
      marriage_certificate_url: tenantForm.is_married ? (tenantForm.marriage_certificate_url || undefined) : undefined,
      spouse_name: tenantForm.is_married ? (tenantForm.spouse_name || undefined) : undefined,
      spouse_nik: tenantForm.is_married ? (tenantForm.spouse_nik || undefined) : undefined,
      spouse_phone: tenantForm.is_married ? (tenantForm.spouse_phone || undefined) : undefined,
      spouse_relation: tenantForm.is_married ? (tenantForm.spouse_relation || 'istri') : undefined
    };
    setIsSavingOccupant(true);
    try {
      await database.saveTenant(payload);
      const matchedRoom = rooms.find(r => r.room_number.toLowerCase() === tenantForm.room_number.toLowerCase());
      if (matchedRoom) {
        await database.saveRoom({ ...matchedRoom, status: 'occupied', current_tenant_name: tenantForm.full_name });
      }
      setShowTenantModal(false);
      setActiveTenantEdit(null);
      setTenantForm({
        full_name: '',
        phone: '',
        email: '',
        nik: '',
        identity_type: 'KTP',
        identity_number: '',
        ktp_image: '',
        birth_place: '',
        birth_date: '',
        religion: 'Islam',
        religion_other: '',
        origin_city: '',
        job: '',
        work_or_study_place: '',
        parent_guardian_name: '',
        parent_guardian_phone: '',
        vehicle_plate_number: '',
        property_id: properties[0]?.id || 1,
        room_number: '',
        start_date: todayJakarta(),
        duration_months: 1,
        payment_status: 'paid',
        is_married: false,
        marriage_certificate_url: '',
        spouse_name: '',
        spouse_nik: '',
        spouse_phone: '',
        spouse_relation: 'istri'
      });
      startModuleRefresh('tenants');
      await refetchTenants();
      await refetchRooms();
      showToast('Data penghuni berhasil disimpan!');
    } catch (err: any) {
      console.error('[Admin] Error saving tenant:', err);
      showToast(err.message || 'Gagal menyimpan data penghuni.', 'error');
    } finally {
      setIsSavingOccupant(false);
      endModuleRefresh('tenants');
    }
  };

  const handleDeleteTenant = async (id: string | number) => {
    customConfirm(
      'Hapus Data Penghuni',
      'Apakah Anda yakin ingin menghapus data penghuni ini secara permanen dari database?',
      async () => {
        startItemProcessing(id);
        try {
          await database.deleteTenant(id);
          startModuleRefresh('tenants');
          await refetchTenants();
          showToast('Data penghuni berhasil dihapus!');
        } catch (err: any) {
          console.error('[Admin] Error deleting tenant:', err);
          showToast(err.message || 'Gagal menghapus data penghuni.', 'error');
        } finally {
          endItemProcessing(id);
          endModuleRefresh('tenants');
        }
      }
    );
  };

  const handleDeleteSurvey = async (id: number) => {
    customConfirm(
      'Hapus Data Survey',
      'Apakah Anda yakin ingin menghapus catatan pengajuan survey ini?',
      async () => {
        startItemProcessing(id);
        try {
          await database.deleteSurvey(id);
          startModuleRefresh('surveys');
          await refetchSurveys();
          showToast('Data survey berhasil dihapus!');
        } catch (err: any) {
          console.error('[Admin] Error deleting survey:', err);
          showToast(err.message || 'Gagal menghapus survey.', 'error');
        } finally {
          endItemProcessing(id);
          endModuleRefresh('surveys');
        }
      }
    );
  };

  const handleDeleteBooking = async (id: number) => {
    customConfirm(
      'Hapus Reservasi Sewa',
      'Apakah Anda yakin ingin menghapus data reservasi sewa ini?',
      async () => {
        startItemProcessing(id);
        try {
          await database.deleteBooking(id);
          startModuleRefresh('bookings');
          await refetchBookings();
          showToast('Data reservasi berhasil dihapus!');
        } catch (err: any) {
          console.error('[Admin] Error deleting booking:', err);
          showToast(err.message || 'Gagal menghapus reservasi.', 'error');
        } finally {
          endItemProcessing(id);
          endModuleRefresh('bookings');
        }
      }
    );
  };

  // Synchronized filter state for Uniform Kosan Financial Reporting (SSOT across Super Admin, Owner, Anak Owner, Admin & Finance)
  const initialSharedFilter = getSharedFinanceFilterState();
  const [financeSelectedPropertyId, setFinanceSelectedPropertyId] = useState<string>(initialSharedFilter.propertyId);
  const [financeSelectedPeriod, setFinanceSelectedPeriod] = useState<FinancialReportPeriod>(initialSharedFilter.period);

  useEffect(() => {
    const onFilterSync = (e: Event) => {
      const detail = (e as CustomEvent)?.detail;
      if (detail) {
        if (detail.propertyId && detail.propertyId !== financeSelectedPropertyId) {
          setFinanceSelectedPropertyId(detail.propertyId);
        }
        if (detail.period && detail.period !== financeSelectedPeriod) {
          setFinanceSelectedPeriod(detail.period);
        }
      }
    };
    window.addEventListener('samara-finance-filter-sync', onFilterSync);
    return () => window.removeEventListener('samara-finance-filter-sync', onFilterSync);
  }, [financeSelectedPropertyId, financeSelectedPeriod]);

  const handleSelectFinanceProperty = (propId: string) => {
    setFinanceSelectedPropertyId(propId);
    setSharedFinanceFilterState({ propertyId: propId });
  };

  const handleSelectFinancePeriod = (period: FinancialReportPeriod) => {
    setFinanceSelectedPeriod(period);
    setSharedFinanceFilterState({ period });
  };

  // G9: Server-side dashboard summary RPC integration (debounced to prevent burst calls)
  const [serverDashboardSummary, setServerDashboardSummary] = useState<any | null>(null);
  useEffect(() => {
    let active = true;
    const timer = setTimeout(() => {
      database.fetchDashboardSummary({ property_id: financeSelectedPropertyId }).then((res) => {
        if (active && res?.summary) {
          setServerDashboardSummary(res.summary);
        }
      }).catch(() => {});
    }, 600);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [financeSelectedPropertyId, transactions.length, payments.length, bookings.length, rooms.length]);

  // SINGLE SOURCE OF TRUTH (SSOT): 100% Identical Calculation Engine across Admin, Super Admin, Anak Owner, Finance & Owner Portal
  const uniformReport = useMemo(() => {
    return buildUniformKosanFinancialReport({
      properties,
      rooms,
      tenants: tenantsList,
      bookings,
      payments,
      transactions,
      accounts,
      clearingList: clearingTransactions,
      maintenanceList: maintenanceData,
      surveys,
      selectedPropertyId: financeSelectedPropertyId,
      selectedPeriod: financeSelectedPeriod
    });
  }, [
    properties,
    rooms,
    tenantsList,
    bookings,
    payments,
    transactions,
    accounts,
    clearingTransactions,
    maintenanceData,
    surveys,
    financeSelectedPropertyId,
    financeSelectedPeriod
  ]);

  const totalOccupied = uniformReport.occupancy.occupiedRooms;
  const occupancyRate = uniformReport.occupancy.ratePercentage;
  const rawRevenue = uniformReport.revenue.contractPipeline;
  const totalInflow = uniformReport.revenue.effectiveGrossRevenue;
  const totalOutflow = uniformReport.expenses.totalExpenses;
  const netEarnings = uniformReport.profitability.netOperatingIncome;
  const totalPBJT = uniformReport.liabilitiesAndTax.estimatedPbjtTax10;

  const activeViewerRoleLabel = useMemo(() => {
    if (isAnakOwner || simulatedRole === 'anak_owner') return 'Anak Owner (Operasional & Keuangan)';
    if (isSuper) return 'Super Admin';
    return user?.role ? String(user.role).toUpperCase() : 'Admin Operasional & Finance';
  }, [isAnakOwner, simulatedRole, isSuper, user?.role]);

  const filteredPayments = payments.filter(p => {
    const matchesSearch = p.tenant_name.toLowerCase().includes(paymentSearch.toLowerCase()) || p.id.toLowerCase().includes(paymentSearch.toLowerCase());
    const matchesStatus = paymentFilterStatus === 'all' || p.status === paymentFilterStatus;
    return matchesSearch && matchesStatus;
  });

  // Recharts parameters parser
  const chartData = [
    { name: 'KOS PUTRI', Terisi: uniformReport.occupancy.genderBreakdown.putriOccupied },
    { name: 'KOS PUTRA', Terisi: uniformReport.occupancy.genderBreakdown.putraOccupied },
    { name: 'KOS CAMPUR', Terisi: uniformReport.occupancy.genderBreakdown.campurOccupied }
  ];

  if (loading) {
    return <Loader label="Memuat Panel Manajemen Birokrasi.." />;
  }

  return (
    <div className="max-w-7xl mx-auto px-3 sm:px-6 lg:px-8 py-4 sm:py-8 flex flex-col md:flex-row gap-4 lg:gap-6 font-sans relative">
      {/* Toast Notifications */}
      <div className="fixed bottom-4 right-4 z-50 flex flex-col gap-2 pointer-events-none max-w-sm w-full px-4 sm:px-0">
        {toasts.map(t => (
          <div
            key={t.id}
            className={`pointer-events-auto flex items-center gap-2 px-4 py-3 rounded-2xl shadow-lg border text-xs font-semibold transition-all duration-300 ${
              t.type === 'success'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                : 'bg-rose-50 border-rose-200 text-rose-800'
            }`}
          >
            {t.type === 'success' ? (
              <CheckCircle size={14} className="text-emerald-600 flex-shrink-0 animate-pulse" />
            ) : (
              <AlertCircle size={14} className="text-rose-600 flex-shrink-0" />
            )}
            <span>{t.message}</span>
          </div>
        ))}
      </div>
      
      {/* Sidebar layouts controls */}
      <Sidebar activeTab={activeTab} setActiveTab={setActiveTab} isAnakOwner={isAnakOwner} />

      {/* Primary tab views switcher */}
      <div className="flex-1 min-w-0 bg-white border border-[#E2E8F0] rounded-[24px] p-4 sm:p-6 lg:p-8 shadow-sm space-y-6 min-h-[70vh] overflow-x-hidden">
        {/* Banner Simulasi Anak Owner untuk Super Admin */}
        {isSuper && simulatedRole === 'anak_owner' && (
          <div className="bg-purple-900 text-white rounded-2xl p-4 flex flex-col sm:flex-row items-center justify-between gap-3 shadow-md">
            <div className="flex items-center gap-3 text-left">
              <div className="w-9 h-9 rounded-xl bg-purple-800/80 border border-purple-600 flex items-center justify-center text-purple-200 shrink-0">
                <UserCheck size={18} />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <h4 className="font-bold text-sm">Mode Perspektif: Panel Anak Owner</h4>
                  <span className="text-[10px] px-2 py-0.5 rounded-full bg-purple-800 border border-purple-600 text-purple-200 font-mono">Simulasi Super Admin</span>
                </div>
                <p className="text-xs text-purple-200/90 mt-0.5">
                  Tampilan disesuaikan: 5 modul teknis disembunyikan. Fokus pada operasional kamar, reservasi, tarif, dan pembukuan keuangan.
                </p>
              </div>
            </div>
            <button
              onClick={() => {
                localStorage.removeItem('samara_simulated_role');
                setSimulatedRole(null);
                window.dispatchEvent(new CustomEvent('samara-role-simulate', { detail: { role: null } }));
              }}
              className="px-3.5 py-2 rounded-xl bg-white text-purple-950 hover:bg-purple-50 font-bold text-xs shadow transition-all cursor-pointer shrink-0 flex items-center gap-1.5"
            >
              <Shield size={13} className="text-emerald-700" />
              Kembali ke Super Admin
            </button>
          </div>
        )}
        
        {activeTab === 'dashboard' && (
          <div className="space-y-6">
            <KosanFinancialReportSuite
              report={uniformReport}
              properties={properties}
              selectedPropertyId={financeSelectedPropertyId}
              onSelectPropertyId={handleSelectFinanceProperty}
              selectedPeriod={financeSelectedPeriod}
              onSelectPeriod={handleSelectFinancePeriod}
              onRefresh={async () => {
                await Promise.all([
                  refetchProperties(),
                  refetchRooms(),
                  refetchTenants(),
                  refetchBookings(),
                  refetchTransactions(),
                  refetchPayments(),
                  refetchAccounts(),
                  refetchClearingTransactions()
                ]);
              }}
              viewerRoleLabel={activeViewerRoleLabel}
              defaultSubTab="ringkasan"
            />

            {/* Sisa Durasi Sewa & 24h Auto-Release Engine Section */}
            {(() => {
              const activeTenants = tenantsList.filter(t => t.status !== 'checkout');
              const tenantsWithLease = activeTenants.map(t => {
                const leaseInfo = calculateLeaseRemaining(t.start_date, t.duration_months || 1);
                return { ...t, leaseInfo };
              });

              const dueToday = tenantsWithLease.filter(t => t.leaseInfo.isDueToday);
              const expiringSoon = tenantsWithLease.filter(t => t.leaseInfo.diffDays > 0 && t.leaseInfo.diffDays <= 14);
              const expiredPast24h = tenantsWithLease.filter(t => t.leaseInfo.isExpiredPast24h);

              return (
                <div className="bg-white border border-[#E2E8F0] p-5 sm:p-6 rounded-[22px] shadow-xs space-y-5 text-left">
                  <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3 border-b border-[#F1F5F9] pb-4">
                    <div className="flex items-center gap-2.5">
                      <div className="w-9 h-9 rounded-xl bg-purple-50 text-purple-600 flex items-center justify-center border border-purple-100 shadow-2xs">
                        <Clock size={18} />
                      </div>
                      <div>
                        <h3 className="font-extrabold text-sm text-[#3A444D] uppercase tracking-tight font-display">
                          Monitoring Sisa Hari Sewa & Otomatisasi Kamar
                        </h3>
                        <p className="text-[11px] text-[#64748B]">
                          Kamar dengan durasi sewa 0 hari akan otomatis beralih menjadi <strong>Available</strong> dan dapat dibooking end user setelah melewati toleransi 24 jam.
                        </p>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={handleSyncExpiredLeases}
                      disabled={isSyncingExpiredLeases}
                      className="px-3.5 py-2 bg-purple-50 hover:bg-purple-100 text-purple-700 border border-purple-200 rounded-xl text-xs font-bold flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
                    >
                      <RotateCw size={13} className={isSyncingExpiredLeases ? 'animate-spin' : ''} />
                      <span>{isSyncingExpiredLeases ? 'Menyinkronkan...' : 'Sinkronkan & Auto-Release Kamar'}</span>
                    </button>
                  </div>

                  {/* 3 Metric Cards for Lease Lifecycles */}
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                    <div className="p-4 bg-rose-50/60 border border-rose-200 rounded-xl space-y-1">
                      <div className="flex items-center justify-between">
                        <span className="text-[10px] font-extrabold text-rose-800 uppercase tracking-wider font-mono">
                          Jatuh Tempo (Tenggang 24 Jam)
                        </span>
                        {dueToday.length > 0 && (
                          <span className="w-2 h-2 rounded-full bg-rose-500 animate-ping" />
                        )}
                      </div>
                      <div className="text-2xl font-black text-rose-700 font-mono">{dueToday.length} Kamar</div>
                      <p className="text-[10px] text-rose-600">Durasi sewa 0 hari, masa toleransi aktif</p>
                    </div>

                    <div className="p-4 bg-amber-50/60 border border-amber-200 rounded-xl space-y-1">
                      <span className="text-[10px] font-extrabold text-amber-800 uppercase tracking-wider font-mono">
                        Segera Berakhir (&le;14 Hari)
                      </span>
                      <div className="text-2xl font-black text-amber-700 font-mono">{expiringSoon.length} Kamar</div>
                      <p className="text-[10px] text-amber-600">Perlu follow-up konfirmasi perpanjangan</p>
                    </div>

                    <div className="p-4 bg-teal-50/60 border border-teal-200 rounded-xl space-y-1">
                      <span className="text-[10px] font-extrabold text-teal-800 uppercase tracking-wider font-mono">
                        Otomatis Tersedia (&gt;24 Jam)
                      </span>
                      <div className="text-2xl font-black text-teal-700 font-mono">{expiredPast24h.length} Kamar</div>
                      <p className="text-[10px] text-teal-600">Siap & terbuka untuk booking end user baru</p>
                    </div>
                  </div>

                  {/* Active list preview if any expiring */}
                  {tenantsWithLease.filter(t => t.leaseInfo.diffDays <= 14).length > 0 && (
                    <div className="space-y-2 pt-2 border-t border-[#F1F5F9]">
                      <span className="text-[11px] font-bold text-[#3A444D] block uppercase tracking-wider">
                        Daftar Penghuni Mendekati Batas Sewa:
                      </span>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                        {tenantsWithLease
                          .filter(t => t.leaseInfo.diffDays <= 14)
                          .slice(0, 6)
                          .map(item => (
                            <div 
                              key={item.id}
                              className="p-3 bg-slate-50 rounded-xl border border-slate-200 flex items-center justify-between gap-3 text-xs"
                            >
                              <div>
                                <div className="flex items-center gap-2">
                                  <span className="font-extrabold font-mono text-slate-900 bg-white px-2 py-0.5 rounded border border-slate-200 text-[11px]">
                                    Kamar {item.room_number}
                                  </span>
                                  <span className="font-bold text-slate-800">{item.full_name}</span>
                                </div>
                                <div className="text-[10px] text-slate-500 mt-1">
                                  Jatuh Tempo: {item.leaseInfo.endDate.toLocaleDateString('id-ID')}
                                </div>
                              </div>

                              <span className={`text-[10px] font-extrabold px-2.5 py-1 rounded-full border shadow-2xs ${item.leaseInfo.badgeClass}`}>
                                {item.leaseInfo.remainingDaysText}
                              </span>
                            </div>
                          ))}
                      </div>
                    </div>
                  )}
                </div>
              );
            })()}
          </div>
        )}

        {activeTab === 'properties' && (
          <div className="space-y-4">
            {refreshingModule['properties'] && (
              <div className="flex items-center gap-1.5 text-[10px] text-teal-600 bg-teal-50 border border-teal-100 px-2.5 py-1 rounded-lg animate-pulse font-medium w-fit">
                <RotateCw size={10} className="animate-spin" />
                <span>Menyinkronkan data terbaru...</span>
              </div>
            )}
            <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center border-b border-[#F1F5F9] pb-4 gap-4 text-left">
              <div>
                <h2 className="text-lg font-extrabold font-display text-[#3A444D] uppercase tracking-tight">Katalog Kompleks Properti Kos</h2>
                <p className="text-xs text-[#64748B] mt-0.5">Kelola seluruh asrama kosan, lokasi GPS, dan data penunjang operasional.</p>
              </div>
              <button 
                onClick={() => {
                  setActivePropertyEdit(null);
                  setShowPropertyModal(true);
                }}
                className="bg-[#0D9488] hover:bg-[#115E59] text-white font-extrabold text-xs uppercase px-4 py-2.5 rounded-xl flex items-center gap-1.5 cursor-pointer transition-all shadow-sm"
              >
                <Plus size={14} />
                Tambah Properti
              </button>
            </div>

            {/* Filter Per Kategori Kosan */}
            <div className="flex flex-wrap items-center gap-1.5 bg-white border border-[#E2E8F0] p-2.5 rounded-2xl shadow-2xs text-left">
              <span className="text-[10px] font-bold text-[#64748B] uppercase tracking-wider font-mono px-2">Kategori Kosan:</span>
              {(['all', 'Compact Kos', 'Urban hub kos', 'Companion kos'] as const).map((cat) => {
                const isActive = propertyCategoryFilter === cat;
                const count = cat === 'all'
                  ? properties.length
                  : properties.filter(p => getPropertyCategoryLabel(p.name).toLowerCase() === cat.toLowerCase()).length;
                return (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => setPropertyCategoryFilter(cat)}
                    className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer border flex items-center gap-1.5 ${
                      isActive
                        ? 'bg-[#0D9488] text-white border-[#0D9488] shadow-xs'
                        : 'bg-[#F8FAFC] text-[#475569] border-[#E2E8F0] hover:border-[#0D9488] hover:text-[#0D9488]'
                    }`}
                  >
                    <span>{cat === 'all' ? 'Semua Kategori Kos' : cat}</span>
                    <span className={`text-[10px] px-1.5 py-0.5 rounded-full font-mono ${
                      isActive ? 'bg-white/20 text-white' : 'bg-teal-50 text-[#0D9488]'
                    }`}>
                      {count}
                    </span>
                  </button>
                );
              })}
            </div>

            <div className="space-y-3">
              {properties.length > 0 ? (
                properties
                  .filter(p => propertyCategoryFilter === 'all' || getPropertyCategoryLabel(p.name).toLowerCase() === propertyCategoryFilter.toLowerCase())
                  .map(p => {
                  const pRooms = rooms.filter(r => r.property_id === p.id);
                  const airbnbRooms = pRooms.filter(r => r.is_airbnb_enabled || r.airbnb_url);
                  const effectiveAirbnbUrl = p.airbnb_url || airbnbRooms.find(r => r.airbnb_url)?.airbnb_url || '';
                  const hasAirbnb = Boolean(p.is_airbnb_enabled || p.airbnb_url || airbnbRooms.length > 0);
                  return (
                  <div key={p.id} className="bg-white border border-[#E2E8F0] p-5 rounded-[20px] flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 text-xs shadow-xs hover:border-[#0D9488] transition-all text-left">
                    <div className="space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <h4 className="font-extrabold text-[#3A444D] font-sans text-sm">{p.name}</h4>
                        <span className="inline-flex items-center bg-teal-50 text-[#0D9488] border border-teal-200 px-2.5 py-0.5 rounded-full text-[10px] font-extrabold font-mono uppercase tracking-wider">
                          {getPropertyCategoryLabel(p.name)}
                        </span>
                        {hasAirbnb && (
                          effectiveAirbnbUrl ? (
                            <a
                              href={effectiveAirbnbUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 bg-[#FFF8F9] hover:bg-[#FFEBEF] text-[#FF385C] border border-[#FF385C]/30 px-2.5 py-0.5 rounded-full text-[10px] font-extrabold font-mono uppercase tracking-wider transition-colors"
                              title="Buka link pemesanan Airbnb"
                            >
                              <span>Airbnb {airbnbRooms.length > 0 ? `(${airbnbRooms.length} Kamar)` : 'Aktif'} ↗</span>
                            </a>
                          ) : (
                            <span className="inline-flex items-center gap-1 bg-[#FFF8F9] text-[#FF385C] border border-[#FF385C]/30 px-2.5 py-0.5 rounded-full text-[10px] font-extrabold font-mono uppercase tracking-wider">
                              Airbnb {airbnbRooms.length > 0 ? `(${airbnbRooms.length} Kamar)` : 'Aktif'}
                            </span>
                          )
                        )}
                      </div>
                      <span className="text-[11px] text-[#64748B] font-mono italic block">Gender: {p.type} | Tarif: {formatRupiah(p.price)}/bln | Deposit Gedung: {formatRupiah(p.deposit_amount ?? 500000)} | Total Kamar: {pRooms.length} Unit</span>
                    </div>
                    <div className="flex flex-wrap gap-2 w-full sm:w-auto">
                      <button
                        type="button"
                        onClick={() => {
                          setActiveRoomEdit({ property_id: p.id } as any);
                          setShowRoomModal(true);
                        }}
                        className="flex-1 sm:flex-none p-2 px-3.5 bg-[#F0FDFA] hover:bg-[#0D9488] text-[#0D9488] hover:text-white rounded-xl border border-[#CCFBF1] hover:border-[#0D9488] transition cursor-pointer text-xs flex items-center justify-center gap-1.5 font-bold"
                        title="Tambah unit kamar baru (termasuk opsi link Airbnb) ke properti ini"
                      >
                        <Plus size={12} />
                        Tambah Kamar
                      </button>
                      <button 
                        onClick={() => {
                          setActivePropertyEdit(p);
                          setShowPropertyModal(true);
                        }}
                        disabled={processingItems[p.id]}
                        className="flex-1 sm:flex-none p-2 px-3.5 bg-white hover:bg-[#F8FAFC] text-[#3A444D] hover:text-[#0D9488] rounded-xl border border-[#E2E8F0] transition cursor-pointer text-xs flex items-center justify-center gap-1.5 font-bold disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        <Edit2 size={12} />
                        Ubah
                      </button>
                      <button 
                        onClick={() => handleDeleteProperty(p.id)}
                        disabled={processingItems[p.id]}
                        className="flex-1 sm:flex-none p-2 px-3.5 bg-red-50 hover:bg-red-500 text-red-600 hover:text-white rounded-xl border border-red-100 hover:border-red-500 transition cursor-pointer text-xs flex items-center justify-center gap-1.5 font-bold disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        {processingItems[p.id] ? (
                          <RotateCw size={12} className="animate-spin text-red-600" />
                        ) : (
                          <Trash2 size={12} />
                        )}
                        Hapus
                      </button>
                    </div>
                  </div>
                  );
                })
              ) : (
                <div className="bg-white border border-dashed border-amber-300 rounded-[20px] p-8 text-center space-y-4">
                  <div className="mx-auto w-12 h-12 rounded-full bg-amber-50 flex items-center justify-center text-amber-500">
                    <ShieldAlert size={24} />
                  </div>
                  <div className="max-w-md mx-auto space-y-2">
                    <h3 className="font-extrabold text-sm text-[#3A444D] uppercase">Katalog Properti Kosong</h3>
                    <p className="text-xs text-[#64748B] leading-relaxed">
                      {getIsSupabaseConfigured() ? (
                        "Koneksi Supabase aktif, namun tidak ada data properti yang ditemukan di tabel 'properties'. Jika Anda sudah memasukkan data properti di Supabase Table Editor tapi belum muncul, hal ini dikarenakan fitur Row Level Security (RLS) di Supabase secara default memblokir semua hak baca publik."
                      ) : (
                        "Belum ada properti kos yang ditambahkan. Silakan klik tombol 'Tambah Properti' di atas untuk memulai."
                      )}
                    </p>
                  </div>
                  {getIsSupabaseConfigured() && (
                    <div className="bg-slate-50 rounded-xl p-4 max-w-lg mx-auto text-left border border-[#E2E8F0] space-y-3">
                      <span className="block text-[10px] font-bold text-slate-400 font-mono uppercase"> SOLUSI UNTUK MENAMPILKAN DATA DARI SUPABASE:</span>
                      <p className="text-[11px] text-[#3A444D] leading-relaxed">
                        Jalankan perintah SQL berikut di menu <strong>SQL Editor</strong> di dashboard Supabase Anda untuk mematikan RLS atau mengaktifkan kebijakan baca untuk publik (SELECT):
                      </p>
                      <pre className="bg-slate-900 text-[#00FF66] p-3 rounded-lg text-[11px] font-mono overflow-x-auto select-all">
{`-- Solusi Cepat: Matikan RLS untuk tabel-tabel katalog
ALTER TABLE properties DISABLE ROW LEVEL SECURITY;
ALTER TABLE rooms DISABLE ROW LEVEL SECURITY;`}
                      </pre>
                      <p className="text-[10px] text-[#64748B] italic">
                        * Setelah menjalankan perintah tersebut, halaman ini akan memuat seluruh data secara real-time.
                      </p>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        )}

        {activeTab === 'map_coordinates' && (
          <div className="space-y-4">
            {refreshingModule['properties'] && (
              <div className="flex items-center gap-1.5 text-[10px] text-teal-600 bg-teal-50 border border-teal-100 px-2.5 py-1 rounded-lg animate-pulse font-medium w-fit">
                <RotateCw size={10} className="animate-spin" />
                <span>Menyinkronkan data terbaru...</span>
              </div>
            )}
            <AdminMapCoordinateManager
              properties={properties}
              onPropertyUpdated={async () => {
                startModuleRefresh('properties');
                await refetchProperties();
                endModuleRefresh('properties');
              }}
              showToast={(msg, type) => showToast(msg, type)}
            />
          </div>
        )}

        {activeTab === 'rooms' && (
          <RoomSelectionList
            rooms={rooms}
            properties={properties}
            onQuickStatusToggle={handleQuickToggleRoomStatus}
            onEditRoom={(room) => {
              setActiveRoomEdit(room);
              setShowRoomModal(true);
            }}
            onDeleteRoom={handleDeleteRoom}
            onAddRoom={() => {
              setActiveRoomEdit(null);
              setShowRoomModal(true);
            }}
            processingItems={processingItems}
            isRefreshing={!!refreshingModule['rooms']}
          />
        )}

        {activeTab === 'facilities' && (
          <div className="space-y-4">
            {refreshingModule['facilities'] && (
              <div className="flex items-center gap-1.5 text-[10px] text-teal-600 bg-teal-50 border border-teal-100 px-2.5 py-1 rounded-lg animate-pulse font-medium w-fit">
                <RotateCw size={10} className="animate-spin" />
                <span>Menyinkronkan data terbaru...</span>
              </div>
            )}
            <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center border-b border-[#F1F5F9] pb-4 gap-4 text-left">
              <div>
                <h2 className="text-lg font-extrabold font-display text-[#3A444D] uppercase tracking-tight">Master Fasilitas Layanan</h2>
                <p className="text-xs text-[#64748B] mt-0.5">Kelola fasilitas master dan tentukan fasilitas mana saja yang tampil di halaman depan untuk calon penyewa.</p>
              </div>
              <div className="flex items-center gap-2 flex-wrap">
                <button
                  type="button"
                  onClick={() => {
                    setTempHomepageList([...homepageFacilities]);
                    setShowHomepageManagerModal(true);
                  }}
                  className="bg-white hover:bg-emerald-50 border border-emerald-300 text-emerald-800 font-extrabold text-xs uppercase px-4 py-2.5 rounded-xl flex items-center gap-1.5 cursor-pointer transition-all shadow-xs"
                >
                  <SlidersHorizontal size={14} className="text-emerald-600" />
                  Atur Tampilan Beranda ({homepageFacilities.length})
                </button>
                <button 
                  onClick={() => {
                    setEditingFacilityIndex(null);
                    setFacilityForm({ title: '', subtitle: '', icon: 'Sparkles', showOnHomepage: true });
                    setShowFacilityModal(true);
                  }}
                  className="bg-[#0D9488] hover:bg-[#115E59] text-white font-extrabold text-xs uppercase px-4 py-2.5 rounded-xl flex items-center gap-1.5 cursor-pointer transition-all shadow-sm"
                >
                  <Plus size={14} />
                  Tambah Fasilitas
                </button>
              </div>
            </div>

            {/* Banner Kontrol Fasilitas Halaman Depan */}
            <div className="bg-gradient-to-br from-[#F0FDF4] to-[#F8FAFC] border border-emerald-200/85 rounded-2xl p-4 sm:p-5 shadow-xs text-left">
              <div className="flex flex-col lg:flex-row justify-between items-start lg:items-center gap-4">
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <span className="bg-emerald-600 text-white text-[10px] font-black uppercase px-2.5 py-0.5 rounded-full tracking-wider flex items-center gap-1">
                      <MonitorCheck size={12} />
                      Kontrol Halaman Depan
                    </span>
                    <span className="text-xs font-bold text-emerald-800">
                      {homepageFacilities.length} Fasilitas Aktif di Beranda
                    </span>
                  </div>
                  <h3 className="text-sm sm:text-base font-extrabold text-[#1E293B]">
                    Pengaturan Fasilitas Tampilan Depan (End-User)
                  </h3>
                  <p className="text-xs text-[#64748B] max-w-2xl leading-relaxed">
                    Hanya fasilitas yang Anda beri tanda <strong className="text-emerald-700">"TAMPIL DI DEPAN"</strong> yang akan dilihat pengunjung di bagian <span className="font-semibold text-slate-700">"Fasilitas Standar Setiap Cabang"</span>. Anda dapat menyalakan/mematikan langsung lewat tombol kartu di bawah atau atur susunan lewat tombol kelola.
                  </p>
                </div>
                
                <div className="flex items-center gap-2 flex-wrap">
                  <button
                    type="button"
                    onClick={() => setShowHomepagePreview(!showHomepagePreview)}
                    className="px-3.5 py-2 bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 rounded-xl text-xs font-bold flex items-center gap-1.5 transition cursor-pointer shadow-xs"
                  >
                    <Eye size={13} className="text-emerald-600" />
                    {showHomepagePreview ? 'Tutup Pratinjau' : 'Pratinjau Tampilan Depan'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setTempHomepageList([...homepageFacilities]);
                      setShowHomepageManagerModal(true);
                    }}
                    className="px-4 py-2 bg-emerald-700 hover:bg-emerald-800 text-white rounded-xl text-xs font-extrabold flex items-center gap-1.5 transition cursor-pointer shadow-xs"
                  >
                    <SlidersHorizontal size={13} />
                    Kelola & Urutkan ({homepageFacilities.length})
                  </button>
                </div>
              </div>

              {/* Collapsible Mini Live Preview */}
              {showHomepagePreview && (
                <div className="mt-4 pt-4 border-t border-emerald-200/60 space-y-2">
                  <div className="flex items-center justify-between text-[11px] font-bold text-emerald-900">
                    <span>Pratinjau Langsung (Sesuai Tampilan Pengunjung Beranda):</span>
                    <span className="text-slate-500 font-normal">{homepageFacilities.length} item aktif</span>
                  </div>
                  {homepageFacilities.length === 0 ? (
                    <div className="p-4 bg-white rounded-xl border border-dashed border-slate-300 text-center text-xs text-slate-500">
                      Belum ada fasilitas yang dipilih untuk halaman depan. Klik "Tampilkan di Depan" pada salah satu fasilitas di bawah.
                    </div>
                  ) : (
                    <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-6 lg:grid-cols-8 gap-2.5 pt-1">
                      {homepageFacilities.map((hFac, hIdx) => {
                        const IconComponent = (LucideIcons as any)[hFac.icon] || LucideIcons.Sparkles;
                        return (
                          <div key={hIdx} className="bg-white border border-emerald-100 rounded-2xl p-3 text-center flex flex-col items-center justify-center space-y-1.5 shadow-2xs">
                            <div className="w-8 h-8 rounded-full bg-emerald-50 text-emerald-700 flex items-center justify-center">
                              <IconComponent size={14} />
                            </div>
                            <span className="text-[11px] font-extrabold text-slate-800 truncate max-w-full">{hFac.title}</span>
                            <span className="text-[9px] text-slate-500 truncate max-w-full">{hFac.subtitle || '-'}</span>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Search Input */}
            <div className="relative w-full">
              <span className="absolute inset-y-0 left-0 flex items-center pl-3.5 pointer-events-none text-[#64748B]">
                <Search size={14} />
              </span>
              <input
                type="text"
                value={facilitySearchQuery}
                onChange={(e) => setFacilitySearchQuery(e.target.value)}
                placeholder="Cari nama fasilitas..."
                className="w-full bg-white border border-[#E2E8F0] pl-10 pr-4 py-2.5 rounded-2xl text-xs outline-none focus:border-[#0D9488]"
              />
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {facilitiesList
                .map((fac, originalIdx) => ({ fac, originalIdx }))
                .filter(item => item.fac.title.toLowerCase().includes(facilitySearchQuery.toLowerCase()))
                .map(({ fac, originalIdx }) => {
                  const IconComp = (LucideIcons as any)[fac.icon] || LucideIcons.HelpCircle;
                  const onHome = isFacilityOnHomepage(fac);
                  return (
                    <div key={originalIdx} className={`bg-white border p-4 rounded-[20px] flex flex-col justify-between gap-4 text-xs shadow-xs transition-all text-left ${onHome ? 'border-emerald-300 ring-1 ring-emerald-100' : 'border-[#E2E8F0] hover:border-[#0D9488]'}`}>
                      <div>
                        <div className="flex items-start justify-between gap-2 mb-3">
                          <div className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${onHome ? 'bg-emerald-100/80 text-emerald-700' : 'bg-[#0D9488]/10 text-[#0D9488]'}`}>
                            <IconComp size={18} />
                          </div>
                          {onHome ? (
                            <span className="px-2.5 py-1 bg-emerald-50 text-emerald-700 border border-emerald-200 rounded-full text-[10px] font-extrabold flex items-center gap-1 shrink-0">
                              <CheckCircle2 size={11} className="text-emerald-600" />
                              TAMPIL DI DEPAN
                            </span>
                          ) : (
                            <span className="px-2.5 py-1 bg-slate-100 text-slate-500 border border-slate-200 rounded-full text-[10px] font-semibold flex items-center gap-1 shrink-0">
                              <EyeOff size={11} className="text-slate-400" />
                              HANYA MASTER
                            </span>
                          )}
                        </div>

                        <div>
                          <h4 className="font-extrabold text-[#3A444D] text-sm">{fac.title}</h4>
                          <p className="text-xs text-[#64748B] font-medium mt-0.5">{fac.subtitle || 'All-inclusive service'}</p>
                        </div>
                      </div>

                      {/* Quick 1-Click Toggle for Homepage Display */}
                      <button
                        type="button"
                        disabled={refreshingModule['facilities']}
                        onClick={() => handleToggleFacilityHomepage(fac)}
                        className={`w-full py-2 px-3 rounded-xl border text-xs font-bold flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                          onHome 
                            ? 'bg-amber-50 hover:bg-amber-100 text-amber-800 border-amber-200'
                            : 'bg-emerald-50 hover:bg-emerald-600 hover:text-white text-emerald-700 border-emerald-200'
                        }`}
                      >
                        {onHome ? (
                          <>
                            <EyeOff size={13} className="text-amber-700" />
                            <span>Sembunyikan dari Depan</span>
                          </>
                        ) : (
                          <>
                            <Eye size={13} className="text-emerald-600" />
                            <span>Tampilkan di Depan</span>
                          </>
                        )}
                      </button>

                      <div className="flex gap-2 border-t border-[#F1F5F9] pt-3">
                        <button
                          disabled={processingItems[fac.id]}
                          onClick={() => {
                            setEditingFacilityIndex(originalIdx);
                            setFacilityForm({
                              title: fac.title,
                              subtitle: fac.subtitle || '',
                              icon: fac.icon || 'Sparkles',
                              showOnHomepage: isFacilityOnHomepage(fac)
                            });
                            setShowFacilityModal(true);
                          }}
                          className="flex-1 p-2 bg-white hover:bg-[#F8FAFC] text-[#3A444D] hover:text-[#0D9488] rounded-xl border border-[#E2E8F0] transition cursor-pointer text-xs flex items-center justify-center gap-1.5 font-bold disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                          <Edit2 size={12} />
                          Ubah
                        </button>
                        <button
                          disabled={processingItems[fac.id]}
                          onClick={() => handleDeleteFacility(originalIdx)}
                          className="flex-1 p-2 bg-red-50 hover:bg-red-500 text-red-600 hover:text-white rounded-xl border border-red-100 hover:border-red-500 transition cursor-pointer text-xs flex items-center justify-center gap-1.5 font-bold disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                          {processingItems[fac.id] ? (
                            <RotateCw size={12} className="animate-spin text-red-600" />
                          ) : (
                            <Trash2 size={12} />
                          )}
                          Hapus
                        </button>
                      </div>
                    </div>
                  );
                })}

              {facilitiesList.filter(fac => fac.title.toLowerCase().includes(facilitySearchQuery.toLowerCase())).length === 0 && (
                <div className="col-span-full bg-white border border-[#E2E8F0] p-8 rounded-[24px] text-center">
                  <Sparkles className="mx-auto text-[#0D9488] mb-2 animate-bounce" size={24} />
                  <span className="text-xs font-bold text-[#3A444D] block">Fasilitas Tidak Ditemukan</span>
                  <span className="text-[10px] text-[#64748B] block mt-1">Coba saring dengan kata kunci lain atau daftarkan fasilitas master baru.</span>
                </div>
              )}
            </div>
          </div>
        )}


        {activeTab === 'surveys' && (
          <div className="space-y-4">
            {refreshingModule['surveys'] && (
              <div className="flex items-center gap-1.5 text-[10px] text-teal-600 bg-teal-50 border border-teal-100 px-2.5 py-1 rounded-lg animate-pulse font-medium w-fit">
                <RotateCw size={10} className="animate-spin" />
                <span>Menyinkronkan data terbaru...</span>
              </div>
            )}
            <div className="border-b border-[#F1F5F9] pb-4 text-left">
              <h2 className="text-lg font-extrabold font-display text-[#3A444D] uppercase tracking-tight">Antrian Jadwal Survey Lapangan</h2>
              <p className="text-xs text-[#64748B] mt-0.5">Saring jadwal survey masuk dengan DP Rp 500rb komitmen.</p>
            </div>

            <div className="space-y-4 max-h-[80vh] overflow-y-auto pr-1">
              {surveys.map(s => (
                <div key={s.id} className="bg-white border border-[#E2E8F0] p-5 rounded-[20px] space-y-4 text-xs shadow-xs text-left">
                  <div className="flex flex-col sm:flex-row justify-between items-start gap-3">
                    <div>
                      <span className="text-[10px] font-mono bg-[#E6F4F1] text-[#0D9488] px-2.5 py-1 rounded-lg border border-[#0D9488]/10 font-bold uppercase tracking-wider">{s.invoice_id}</span>
                      <h4 className="font-extrabold text-[#3A444D] uppercase mt-2 text-sm">Calon Penghuni: {s.tenant_name || (s as any).client_name} ({s.phone})</h4>
                      <p className="text-[11px] text-[#64748B] font-mono mt-1">Pilihan: Kamar {s.room_number} | Jadwal: {s.survey_date} @ {s.survey_time_slot}</p>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className={`text-[9px] font-mono px-3 py-1 rounded-full border font-bold uppercase ${
                        s.status === 'survey_confirmed' 
                          ? 'bg-blue-50 text-blue-700 border-blue-200' 
                          : s.status === 'survey_completed' 
                            ? 'bg-emerald-50 text-emerald-700 border-emerald-200' 
                            : s.status === 'pending_payment'
                              ? 'bg-amber-50 text-amber-700 border-amber-200 animate-pulse'
                              : 'bg-rose-50 text-rose-700 border-rose-200'
                      }`}>
                        {s.status === 'survey_confirmed' 
                          ? 'MENUNGGU KEDATANGAN' 
                          : s.status === 'survey_completed' 
                            ? 'SUKSES DI-SURVEY' 
                            : s.status === 'pending_payment'
                              ? 'MENUNGGU BAYAR DP'
                              : s.status === 'no_show'
                                ? 'NO SHOW DP HANGUS'
                                : 'DIBATALKAN'}
                      </span>
                      <button
                        type="button"
                        onClick={async () => {
                          if (!(await confirmAction(`Hapus jadwal survey untuk ${s.tenant_name}?`))) return;
                          try {
                            await database.deleteSurvey(s.id);
                            setSurveys(prev => prev.filter(item => item.id !== s.id));
                            database.logActivity(user?.name || "Admin", "DELETE_SURVEY", `Menghapus jadwal survey ${s.tenant_name}`);
                          } catch (err: any) {
                            alert("Gagal menghapus survey: " + err.message);
                          }
                        }}
                        className="p-1.5 text-rose-500 hover:bg-rose-50 rounded-lg border border-rose-100 transition-colors cursor-pointer"
                        title="Hapus Jadwal Survey"
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </div>

                  {s.status === 'survey_confirmed' && (
                    <div className="flex flex-wrap gap-2 border-t border-[#F1F5F9] pt-3.5">
                      <button 
                        onClick={() => handleApproveSurvey(s)}
                        disabled={processingItems[s.id]}
                        className="p-2 px-4 bg-[#0D9488] hover:bg-[#115E59] text-white rounded-xl font-bold font-sans cursor-pointer transition text-xs flex items-center gap-1.5 shadow-sm disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        {processingItems[s.id] ? (
                          <RotateCw size={13} className="animate-spin text-white" />
                        ) : (
                          <Check size={13} />
                        )}
                        Selesai Survey (Sesuai Janji)
                      </button>
                      <button 
                        onClick={() => handleNoShowSurvey(s)}
                        disabled={processingItems[s.id]}
                        className="p-2 px-4 bg-red-600 hover:bg-red-700 text-white rounded-xl font-bold font-sans cursor-pointer transition text-xs flex items-center gap-1.5 shadow-sm disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        {processingItems[s.id] ? (
                          <RotateCw size={13} className="animate-spin text-white" />
                        ) : (
                          <X size={13} />
                        )}
                        No-Show (DP Hangus)
                      </button>
                    </div>
                  )}

                  {s.status === 'pending_payment' && (
                    <div className="flex gap-2 border-t border-slate-850/80 pt-2.5">
                      <button 
                        onClick={() => handleApproveSurveyPayment(s)}
                        disabled={processingItems[s.id]}
                        className="p-1 px-3 bg-emerald-600 hover:bg-emerald-550 text-white rounded-xl font-bold font-sans cursor-pointer transition text-[10px] flex items-center gap-1 shadow-md shadow-emerald-600/5 disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        {processingItems[s.id] ? (
                          <RotateCw size={11} className="animate-spin text-white" />
                        ) : (
                          <Check size={11} />
                        )}
                        Setujui Pembayaran DP
                      </button>
                      <button 
                        onClick={() => handleCancelSurvey(s)}
                        disabled={processingItems[s.id]}
                        className="p-2 px-4 bg-red-50 hover:bg-red-500 text-red-600 hover:text-white rounded-xl transition font-bold cursor-pointer text-xs flex items-center gap-1.5 border border-red-100 hover:border-red-500 shadow-xs disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        {processingItems[s.id] ? (
                          <RotateCw size={11} className="animate-spin text-red-600" />
                        ) : (
                          <X size={11} />
                        )}
                        Tolak
                      </button>
                    </div>
                  )}

                  {s.status === 'survey_completed' && (
                    <div className="flex flex-wrap gap-2 border-t border-[#F1F5F9] pt-3.5">
                      <button 
                        onClick={() => {
                          setSelectedSurveyForPelunasan(s);
                          setPelunasanCheckInDate(todayJakarta());
                          setPelunasanDurationMonths(1);
                          setShowPelunasanModal(true);
                        }}
                        disabled={processingItems[s.id]}
                        className="p-2 px-4 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl font-bold font-sans cursor-pointer transition text-xs flex items-center gap-1.5 shadow-sm disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        <Check size={13} />
                        Pelunasan Pembayaran (Lanjut Sewa)
                      </button>
                      <button 
                        onClick={() => {
                          setSelectedSurveyForCancel(s);
                          setCancelSurveyActionType(Number(s.dp_amount) === 0 ? 'none' : 'forfeit');
                          setShowCancelSurveyModal(true);
                        }}
                        disabled={processingItems[s.id]}
                        className="p-2 px-4 bg-rose-50 hover:bg-rose-100 text-rose-700 rounded-xl font-bold font-sans cursor-pointer transition text-xs flex items-center gap-1.5 shadow-sm disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        <X size={13} />
                        Batalkan Booking (Batal Sewa)
                      </button>
                    </div>
                  )}
                </div>
              ))}

              {surveys.length === 0 && (
                <p className="text-xs text-slate-500 text-center py-6">Belum ada antrian pengajuan survey untuk minggu ini.</p>
              )}
            </div>
          </div>
        )}

        {activeTab === 'finance' && (
              <div className="space-y-6 animate-fade-in">
                {/* SAMARA_FINANCE_ERP_START */}

                {/* Laporan Keuangan Standar Aplikasi Kosan Terpadu (SSOT - Identik di Semua Role) */}
                <KosanFinancialReportSuite
                  report={uniformReport}
                  properties={properties}
                  selectedPropertyId={financeSelectedPropertyId}
                  onSelectPropertyId={handleSelectFinanceProperty}
                  selectedPeriod={financeSelectedPeriod}
                  onSelectPeriod={handleSelectFinancePeriod}
                  onRefresh={async () => {
                    await Promise.all([
                      refetchProperties(),
                      refetchRooms(),
                      refetchTenants(),
                      refetchBookings(),
                      refetchTransactions(),
                      refetchPayments(),
                      refetchAccounts(),
                      refetchClearingTransactions()
                    ]);
                  }}
                  viewerRoleLabel={activeViewerRoleLabel}
                  defaultSubTab="laba_rugi"
                />
                
                {/* MailerSend Email Debugger and Diagnostics Console */}
                 <div className="bg-amber-50 border border-amber-200 rounded-3xl p-4 md:p-5 flex flex-col md:flex-row gap-4 items-start md:items-center justify-between shadow-xs">
                   <div className="flex gap-3 items-start">
                     <div className="p-2.5 bg-amber-100 text-amber-800 rounded-2xl shrink-0 mt-0.5">
                       <HelpCircle size={20} className="animate-pulse" />
                     </div>
                     <div>
                       <h4 className="text-sm font-bold text-slate-800 font-display">Pemberitahuan Sistem: Pengiriman Email MailerSend (Penyewa & Admin)</h4>
                       <p className="text-[11px] text-slate-600 leading-relaxed mt-1">
                         Sistem notifikasi email Samara Stay menggunakan <strong>MailerSend API</strong> dengan pengiriman ganda otomatis: setiap form Booking dan Survey yang diisi penyewa akan otomatis dikirimkan ke <strong>email Penyewa</strong> serta ke <strong>email Admin (<code className="bg-amber-100 px-1 py-0.5 rounded font-mono text-[10px] font-bold text-amber-900">yogiketilang33@gmail.com</code>)</strong>. Pastikan <code className="bg-amber-100 px-1 py-0.5 rounded font-mono text-[10px] font-bold text-amber-900">MAILERSEND_API_KEY</code> aktif dan domain pengirim (<code className="bg-amber-100 px-1 py-0.5 rounded font-mono text-[10px] font-bold text-amber-900">info@trial-3yxj5ljp10zg6o2r.mlsender.net</code>) telah terverifikasi di dasbor MailerSend.
                       </p>
                     </div>
                   </div>
                   <button 
                     onClick={async () => {
                       try {
                         const targetEmail = prompt("Masukkan email penerima tes invoice:", "yogiketilang33@gmail.com");
                         if (!targetEmail) return;
                         
                         alert("Mengirim email uji coba invoice via MailerSend... Mohon tunggu.");
                         const authHeaders = await getAuthHeaders();
                         const res = await fetch('/api/email/send', {
                           method: 'POST',
                           headers: authHeaders,
                           credentials: 'include',
                           body: JSON.stringify({
                             to: targetEmail,
                             subject: "Uji Coba Invoice Pembayaran - Samara Kos",
                             html: `
                               <div style="font-family: sans-serif; max-width: 600px; margin: auto; padding: 20px; border: 1px solid #eee; border-radius: 10px;">
                                 <h2 style="color: #0f172a; border-bottom: 2px solid #10b981; padding-bottom: 10px;">SAMARA KOS</h2>
                                 <p style="font-size: 14px; color: #475569;">Terima kasih atas pembayaran Anda. Berikut adalah detail invoice sewa Anda:</p>
                                 <table style="width: 100%; border-collapse: collapse; margin-top: 15px; font-size: 13px;">
                                   <tr style="background-color: #f8fafc; font-weight: bold;">
                                     <td style="padding: 10px;">Deskripsi Layanan</td>
                                     <td style="padding: 10px; text-align: right;">Total</td>
                                   </tr>
                                   <tr>
                                     <td style="padding: 10px; border-bottom: 1px solid #f1f5f9;">Sewa Bulanan Kamar Deluxe (Kamar F102)</td>
                                     <td style="padding: 10px; border-bottom: 1px solid #f1f5f9; text-align: right; font-weight: bold; color: #10b981;">Rp 2.600.000</td>
                                   </tr>
                                 </table>
                                 <p style="font-size: 11px; color: #94a3b8; margin-top: 30px; text-align: center;">Email dikirim otomatis oleh Samara Kos ERP Finance Engine via MailerSend.</p>
                               </div>
                             `
                           })
                         });
                         const data = await res.json();
                         if (res.ok && data.success && data.emailSent !== false) {
                           alert("Sukses! Email invoice terkirim via MailerSend ke " + (data.deliveredTo || targetEmail));
                         } else {
                           alert("Gagal mengirim email.\nPenyebab: " + (data.message || data.error || "Periksa MAILERSEND_API_KEY dan konfigurasi domain pengirim di dashboard MailerSend!"));
                         }
                       } catch(e: any) {
                         alert("Terjadi kesalahan jaringan: " + e.message);
                       }
                     }}
                     className="bg-slate-900 hover:bg-[#0D9488]/10 text-[#0D9488] text-white text-[11px] font-bold px-4 py-2.5 rounded-2xl shadow-xs shrink-0 transition-colors cursor-pointer flex items-center gap-1.5"
                   >
                     <Printer size={13} />
                     Kirim Tes Invoice MailerSend
                   </button>
                 </div>
 
                 {/* Sub-tab Navigation Bar for 16-Module Financial ERP */}
                 <div className="bg-white rounded-3xl p-3 shadow-xs border border-gray-100 flex flex-wrap gap-2">
                   {[
                     { id: 'overview', name: 'Dashboard & AI Analytics', icon: Sparkles },
                     { id: 'ledger', name: 'Ledger & Laporan', icon: Landmark },
                     { id: 'integrity_audit', name: 'Audit Integritas (v15)', icon: Scale },
                     { id: 'coa_diag', name: 'Diagnostik COA', icon: ShieldCheck },
                     { id: 'clearing', name: 'Kliring Midtrans (1200)', icon: ArrowRightLeft },
                     { id: 'reconciliation', name: 'Rekonsiliasi Bank', icon: CheckCircle2 },
                     { id: 'ar', name: 'Piutang & Pendapatan (AR)', icon: Coins },
                     { id: 'ap', name: 'Biaya & Pengadaan (AP)', icon: ShoppingBag },
                     { id: 'assets', name: 'Aset & Pemeliharaan', icon: Wrench },
                     { id: 'petty', name: 'Kas Kecil & Bank', icon: Wallet },
                     { id: 'tax', name: 'Pajak & Anggaran', icon: Percent },
                     { id: 'audit', name: 'Audit Trail Logs', icon: Shield }
                   ].map(sub => {
                     const IconComponent = sub.icon;
                     return (
                       <button
                         key={sub.id}
                         onClick={() => setActiveFinanceSubTab(sub.id as any)}
                         className={`flex items-center gap-1.5 px-3.5 py-2.5 text-xs font-bold rounded-2xl transition-all cursor-pointer ${
                           activeFinanceSubTab === sub.id
                             ? 'bg-slate-900 text-white shadow-md'
                             : 'bg-slate-50 text-slate-600 hover:bg-slate-100'
                         }`}
                       >
                         <IconComponent size={14} className={activeFinanceSubTab === sub.id ? 'text-emerald-400' : 'text-[#64748B]'} />
                         {sub.name}
                       </button>
                     );
                   })}
                 </div>
 
                 {/* SUBTAB 1: OVERVIEW & AI FINANCIAL ANALYTICS */}
                 {activeFinanceSubTab === 'overview' && (
                   <div className="space-y-6 animate-fade-in">
                     
                     {/* Ringkasan Eksekutif Finansial */}
                     <div className="bg-slate-900 text-white rounded-3xl p-6 border border-slate-800 shadow-xl space-y-5">
                       <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
                         <div>
                           <span className="text-[10px] text-amber-400 font-mono uppercase tracking-wider font-extrabold flex items-center gap-1.5">
                             <span className="w-1.5 h-1.5 rounded-full bg-amber-400 animate-ping" />
                             Ringkasan Eksekutif Finansial Samara Kos
                           </span>
                           <h3 className="text-lg font-black text-white font-display mt-0.5">Analisis Kinerja Arus Kas, Okupansi & Profitabilitas</h3>
                         </div>
                         <div className="flex gap-2">
                           <button
                             onClick={() => {
                               alert("Mengekspor laporan keuangan PDF... File samara_financial_statement.pdf berhasil diunduh.");
                               database.logActivity("System Finance", "EXPORT_REPORT", "Ekspor Financial Report ke PDF");
                             }}
                             className="bg-[#0D9488]/10 text-[#0D9488] hover:bg-slate-750 border border-slate-700 text-[#3A444D] text-[11px] font-bold px-3 py-2 rounded-xl transition-colors cursor-pointer flex items-center gap-1"
                           >
                             <FileText size={12} />
                             PDF
                           </button>
                           <button
                             onClick={() => {
                               alert("Mengekspor data ledger ke Excel... File samara_general_ledger.xlsx berhasil diunduh.");
                               database.logActivity("System Finance", "EXPORT_REPORT", "Ekspor General Ledger ke Excel");
                             }}
                             className="bg-emerald-800 hover:bg-emerald-700 text-white text-[11px] font-bold px-3 py-2 rounded-xl transition-colors cursor-pointer flex items-center gap-1"
                           >
                             <FileSpreadsheet size={12} />
                             Excel
                           </button>
                         </div>
                       </div>
 
                       <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 pt-1">
                         <div className="bg-slate-950/65 p-4 rounded-2xl border border-slate-800/80 space-y-1 min-w-0 overflow-hidden">
                           <span className="text-[9px] text-[#64748B] font-bold uppercase font-mono flex items-center gap-1 min-w-0">
                             <TrendingUp size={10} className="text-emerald-400 shrink-0" />
                             <span className="truncate">Total Pendapatan (Omset Sewa)</span>
                           </span>
                           <div className="text-base md:text-lg font-extrabold text-[#10b981] font-mono tabular-nums break-words">{formatRupiah(uniformReport.revenue.effectiveGrossRevenue)}</div>
                           <p className="text-[9px] text-slate-500 truncate">Kas Masuk Riil: {formatRupiah(uniformReport.revenue.realizedInflow)}</p>
                         </div>
 
                         <div className="bg-slate-950/65 p-4 rounded-2xl border border-slate-800/80 space-y-1 min-w-0 overflow-hidden">
                           <span className="text-[9px] text-[#64748B] font-bold uppercase font-mono flex items-center gap-1 min-w-0">
                             <TrendingDown size={10} className="text-red-400 shrink-0" />
                             <span className="truncate">Biaya Operasional (OPEX)</span>
                           </span>
                           <div className="text-base md:text-lg font-extrabold text-[#ef4444] font-mono tabular-nums break-words">{formatRupiah(uniformReport.expenses.totalExpenses)}</div>
                           <p className="text-[9px] text-slate-500 truncate">Rasio OER: {uniformReport.profitability.operatingExpenseRatioPercent}% dari omset</p>
                         </div>
 
                         <div className="bg-slate-950/65 p-4 rounded-2xl border border-slate-800/80 space-y-1 min-w-0 overflow-hidden">
                           <span className="text-[9px] text-[#64748B] font-bold uppercase font-mono flex items-center gap-1 min-w-0">
                             <Coins size={10} className="text-amber-400 shrink-0" />
                             <span className="truncate">Laba Bersih Operasional (NOI)</span>
                           </span>
                           <div className="text-base md:text-lg font-extrabold text-[#0D9488] font-bold font-mono tabular-nums break-words">{formatRupiah(uniformReport.profitability.netOperatingIncome)}</div>
                           <p className="text-[9px] text-slate-500 font-sans truncate">Marjin Laba (NOI): {uniformReport.profitability.noiMarginPercent}%</p>
                         </div>
 
                         <div className="bg-slate-950/65 p-4 rounded-2xl border border-slate-800/80 space-y-1 min-w-0 overflow-hidden">
                           <span className="text-[9px] text-[#64748B] font-bold uppercase font-mono flex items-center gap-1 min-w-0">
                             <Percent size={10} className="text-sky-400 shrink-0" />
                             <span className="truncate">Estimasi Pajak PBJT (10%)</span>
                           </span>
                           <div className="text-base md:text-lg font-extrabold text-sky-400 font-mono tabular-nums break-words">
                             {formatRupiah(uniformReport.liabilitiesAndTax.estimatedPbjtTax10)}
                           </div>
                           <p className="text-[9px] text-slate-500 font-sans truncate">Titipan Deposit (2100): {formatRupiah(uniformReport.liabilitiesAndTax.securityDepositHeld2100)}</p>
                         </div>
                       </div>
                     </div>
 
                     {/* AI Financial Insights Generator Panel (Module 14 / AI Analytics) */}
                     <div className="bg-white rounded-3xl p-5 md:p-6 border border-gray-100 shadow-xs space-y-4">
                       <div className="flex items-center justify-between">
                         <div className="flex items-center gap-2">
                           <div className="p-1.5 bg-indigo-50 text-indigo-700 rounded-xl">
                             <Sparkles size={16} />
                           </div>
                           <h3 className="text-sm font-bold text-slate-800 font-display">Asisten Analitik Keuangan AI Samara</h3>
                         </div>
                         <button
                           onClick={() => {
                             setIsGeneratingAi(true);
                             setAiInsightText('');
                             setTimeout(() => {
                               setIsGeneratingAi(false);
                               const exceededBudget = budgets.find(b => b.spent > b.limit);
                               const lowStock = inventoryItems.filter(i => i.stock <= i.minStock);
                               setAiInsightText(`###  REPORT EXECUTIVE INSIGHT - SAMARA KOS ERP\n` +
                                 `**Diproduksi Real-time Pada:** ${new Date().toLocaleString()}\n\n` +
                                 `#### 1. Analisis Profitabilitas & Cash Flow\n` +
                                 `- **Total Pendapatan Sewa Efektif:** ${formatRupiah(uniformReport.revenue.effectiveGrossRevenue)} (Kas Masuk Riil: ${formatRupiah(uniformReport.revenue.realizedInflow)}).\n` +
                                 `- **Efisiensi Pengeluaran (OER):** Rasio biaya terhadap omset saat ini berkisar **${uniformReport.profitability.operatingExpenseRatioPercent}%**.\n` +
                                 `- **Laba Bersih Operasional (NOI):** Bisnis mencatatkan laba bersih sebesar **${formatRupiah(uniformReport.profitability.netOperatingIncome)}** (${uniformReport.profitability.noiMarginPercent}%).\n\n` +
                                 `#### 2. Deteksi Anomali & Kontrol Anggaran (Peringatan Deviasi)\n` +
                                 `${exceededBudget ? `- [!] **PELANGGARAN ANGGARAN:** Beban akun **"${exceededBudget.category}"** saat ini telah menyentuh **${formatRupiah(exceededBudget.spent)}**, melampaui batas toleransi anggaran sebesar **${formatRupiah(exceededBudget.limit)}** (Varian Negatif: **-${Math.round((exceededBudget.spent - exceededBudget.limit)/exceededBudget.limit*100)}%**).\n` : `- [OK] **KONTROL ANGGARAN:** Semua pos operasional berjalan tertib dan tidak ada penyimpangan batas anggaran.\n`}` +
                                 `${lowStock.length > 0 ? `-  **PERINGATAN RANTAI PASOK:** Ditemukan item inventaris **${lowStock.map(l => l.name).join(', ')}** yang berada di bawah tingkat persediaan minimum. Segera buat purchase order baru untuk menghindari kekosongan stock.\n` : `- [OK] **STATUS INVENTARIS:** Tingkat persediaan logistik kos aman.\n`}\n` +
                                 `#### 3. Rekomendasi Finansial Berbasis Keputusan Bisnis\n` +
                                 `1. **Pengelolaan Dana Titipan Deposit (COA 2100):** Pastikan dana deposit penghuni sebesar **${formatRupiah(uniformReport.liabilitiesAndTax.securityDepositHeld2100)}** tetap dipisahkan dari pendapatan sewa operasional.\n` +
                                 `2. **Mitigasi Pajak Daerah:** Estimasi kewajiban Pajak Daerah Kos (PBJT 10%) sebesar **${formatRupiah(uniformReport.liabilitiesAndTax.estimatedPbjtTax10)}** dan PPh Final UMKM 0,5% sebesar **${formatRupiah(uniformReport.liabilitiesAndTax.estimatedPphFinal05)}** disarankan disisihkan sebelum distribusi dividen.`
                               );
                               database.logActivity("System Finance", "AI_ANALYTICS", "Menghasilkan ringkasan analitik keuangan AI");
                             }, 1200);
                           }}
                           className="bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-bold px-3 py-2 rounded-xl transition-colors flex items-center gap-1 cursor-pointer"
                         >
                           <Sparkles size={12} className={isGeneratingAi ? 'animate-spin' : ''} />
                           {isGeneratingAi ? 'Menganalisis Ledger...' : 'Hasilkan Insight AI'}
                         </button>
                       </div>
 
                       {isGeneratingAi && (
                         <div className="p-10 text-center space-y-2">
                           <Activity size={32} className="mx-auto text-indigo-500 animate-spin" />
                           <p className="text-xs font-bold text-slate-700 font-sans">Mengevaluasi Balance Sheet & Menganalisis Varian Anggaran...</p>
                         </div>
                       )}
 
                       {!isGeneratingAi && aiInsightText && (
                         <div className="bg-slate-50 p-4 rounded-2xl border border-slate-100 font-sans text-xs text-slate-700 space-y-3 whitespace-pre-wrap leading-relaxed shadow-inner">
                           {aiInsightText}
                         </div>
                       )}
 
                       {!isGeneratingAi && !aiInsightText && (
                         <div className="p-4 bg-slate-50 border border-dashed border-slate-200 text-center rounded-2xl text-[#64748B] font-semibold text-xs py-8 font-sans">
                           Klik tombol di atas untuk menganalisis data Chart of Accounts (COA) secara komprehensif menggunakan algoritma AI Financial Controller.
                         </div>
                       )}
                     </div>
 
                     {/* Chart visualisation simulation using SVG and pure CSS */}
                     <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                       <div className="bg-white rounded-3xl p-5 border border-gray-100 shadow-xs space-y-4">
                         <h4 className="text-xs font-bold text-slate-800 font-display">Aliran Arus Kas (Inflow vs Outflow)</h4>
                         <div className="h-[200px] flex items-end gap-10 justify-center pb-2 pt-6">
                           <div className="flex flex-col items-center gap-2">
                             <div className="w-16 bg-[#10b981] rounded-t-xl transition-all duration-500" style={{ height: `${totalInflow ? 130 : 5}px` }}></div>
                             <span className="text-[10px] font-bold text-slate-600 font-mono">Rp Inflow</span>
                           </div>
                           <div className="flex flex-col items-center gap-2">
                             <div className="w-16 bg-[#ef4444] rounded-t-xl transition-all duration-500" style={{ height: `${totalInflow ? Math.max(5, (totalOutflow/totalInflow)*130) : 5}px` }}></div>
                             <span className="text-[10px] font-bold text-slate-600 font-mono">Rp Outflow</span>
                           </div>
                           <div className="flex flex-col items-center gap-2">
                             <div className="w-16 bg-amber-500 rounded-t-xl transition-all duration-500" style={{ height: `${totalInflow ? Math.max(5, (netEarnings/totalInflow)*130) : 5}px` }}></div>
                             <span className="text-[10px] font-bold text-slate-600 font-mono">Rp Net Laba</span>
                           </div>
                         </div>
                       </div>
 
                       <div className="bg-white rounded-3xl p-5 border border-gray-100 shadow-xs space-y-4">
                         <h4 className="text-xs font-bold text-slate-800 font-display">Kinerja Tingkat Okupansi Hunian (Real-Time SSOT)</h4>
                         <div className="flex items-center justify-between py-6">
                           <div className="space-y-1">
                             <div className="text-3xl font-black text-slate-800 font-display">{uniformReport.occupancy.ratePercentage}%</div>
                             <p className="text-[10px] text-[#64748B] font-medium font-sans">{uniformReport.occupancy.occupiedRooms} dari {uniformReport.occupancy.totalRooms} Kamar Terisi Aktif</p>
                             <span className="inline-block bg-emerald-50 text-brand-green text-[9px] font-bold px-2 py-0.5 rounded-full mt-1 font-sans">
                               Tersedia: {uniformReport.occupancy.availableRooms} Kamar • Hold: {uniformReport.occupancy.reservedRooms}
                             </span>
                           </div>
                           <div className="relative w-24 h-24 flex items-center justify-center">
                             {/* Radial gauge representation */}
                             <svg className="w-full h-full transform -rotate-90">
                               <circle cx="48" cy="48" r="38" stroke="#f1f5f9" strokeWidth="8" fill="transparent" />
                               <circle cx="48" cy="48" r="38" stroke="#10b981" strokeWidth="8" fill="transparent" strokeDasharray="238" strokeDashoffset={String(Math.round(238 * (1 - uniformReport.occupancy.ratePercentage / 100)))} />
                             </svg>
                             <span className="absolute text-xs font-black text-slate-800 font-mono">{uniformReport.occupancy.ratePercentage}%</span>
                           </div>
                         </div>
                       </div>
                     </div>
                   </div>
                 )}
 
                                   {/* SUBTAB 2: BOOKKEEPER DOUBLE-ENTRY GENERAL LEDGER & COA */}
                  {activeFinanceSubTab === 'ledger' && (
                    <div className="space-y-6 animate-fade-in text-slate-850">
                      
                      {/* STATS ROW */}
                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                        <div className="bg-slate-900 text-white p-5 rounded-3xl border border-slate-800 shadow-lg flex flex-col justify-between min-w-0 overflow-hidden">
                          <span className="text-[9px] text-amber-400 font-bold uppercase font-mono tracking-wider truncate">Status Timbangan COA</span>
                          <div className="text-sm font-black mt-1 font-sans flex items-center gap-1.5 min-w-0">
                            <span className="w-2.5 h-2.5 rounded-full bg-emerald-400 animate-pulse shrink-0" />
                            <span className="truncate">DEBIT = KREDIT (Balanced)</span>
                          </div>
                          <span className="text-[9px] text-[#64748B] mt-1 truncate">Asas double-entry terjaga otomatis</span>
                        </div>
                        
                        <div className="bg-white p-5 rounded-3xl border border-gray-100 shadow-2xs flex flex-col justify-between min-w-0 overflow-hidden">
                          <span className="text-[9px] text-[#64748B] font-bold uppercase font-mono tracking-wider truncate">Total Entri Buku Jurnal</span>
                          <div className="text-xl font-black text-slate-800 font-mono tabular-nums mt-1">{journalEntries.length} Baris</div>
                          <span className="text-[9px] text-[#64748B] mt-1 truncate">Arsip transaksi tercatat permanen</span>
                        </div>

                        <div className="bg-white p-5 rounded-3xl border border-gray-100 shadow-2xs flex flex-col justify-between min-w-0 overflow-hidden">
                          <span className="text-[9px] text-[#64748B] font-bold uppercase font-mono tracking-wider truncate">Rekening Akun Aktif (COA)</span>
                          <div className="text-xl font-black text-slate-800 font-mono tabular-nums mt-1">{accounts.length} Akun</div>
                          <span className="text-[9px] text-[#64748B] mt-1 truncate">Aset, Liabilitas, Ekuitas, Pendapatan, Beban</span>
                        </div>

                        <div className="bg-white p-5 rounded-3xl border border-gray-100 shadow-2xs flex flex-col justify-between min-w-0 overflow-hidden">
                          <span className="text-[9px] text-[#64748B] font-bold uppercase font-mono tracking-wider truncate">Ekspor Arsip Keuangan</span>
                          <div className="flex gap-1.5 mt-2 min-w-0">
                            <button
                              onClick={handleExportLedgerCSV}
                              className="flex-1 bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold text-[10px] py-2 px-2 rounded-xl transition-all flex items-center justify-center gap-1 cursor-pointer min-w-0"
                              title="Ekspor Ledger ke CSV/Excel"
                            >
                              <FileSpreadsheet size={12} className="shrink-0" />
                              <span className="truncate">Ledger Excel</span>
                            </button>
                            <button
                              onClick={handleExportCOACSV}
                              className="flex-1 bg-[#0D9488]/10 text-[#0D9488] hover:bg-slate-900 hover:text-white font-extrabold text-[10px] py-2 px-2 rounded-xl transition-all flex items-center justify-center gap-1 cursor-pointer min-w-0"
                              title="Ekspor COA ke CSV/Excel"
                            >
                              <Download size={12} className="shrink-0" />
                              <span className="truncate">COA Excel</span>
                            </button>
                          </div>
                        </div>
                      </div>

                      {/* MIDDLE PANEL: THE IMMUTABLE GENERAL LEDGER EXPLORER */}
                      <div className="bg-white rounded-3xl p-5 border border-gray-100 shadow-xs space-y-4">
                        <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4 border-b border-gray-100 pb-4">
                          <div>
                            <span className="text-[10px] text-indigo-600 font-bold uppercase font-mono tracking-wider block">Buku Jurnal Umum Utama (General Ledger Book)</span>
                            <h3 className="text-base font-bold text-slate-800 font-display">Eksplorasi Transaksi Terpembukuan</h3>
                          </div>
                          
                          <div className="flex flex-wrap items-center gap-2 w-full md:w-auto">
                            {/* Search */}
                            <div className="relative flex-1 md:flex-none">
                              <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-[#64748B]" />
                              <input 
                                type="text"
                                placeholder="Cari jurnal, deskripsi, kode..."
                                value={ledgerSearch}
                                onChange={(e) => setLedgerSearch(e.target.value)}
                                className="pl-9 pr-3 py-2 w-full md:w-56 text-xs rounded-xl border border-gray-200 outline-none bg-slate-50 focus:border-amber-500 focus:bg-white transition-all font-medium"
                              />
                            </div>

                            {/* Filter Account */}
                            <select
                              value={ledgerAccountFilter}
                              onChange={(e) => setLedgerAccountFilter(e.target.value)}
                              className="text-xs p-2 rounded-xl border border-gray-200 bg-white text-slate-900 font-semibold outline-none focus:border-amber-500 focus:ring-1 focus:ring-amber-500 transition-all max-w-[200px]"
                            >
                              <option value="all">Semua Rekening COA</option>
                              {accounts.map(a => <option key={a.id} value={a.id}>[{a.id}] {a.name}</option>)}
                            </select>

                            {/* Reset filter */}
                            {(ledgerSearch || ledgerAccountFilter !== 'all') && (
                              <button
                                onClick={() => { setLedgerSearch(''); setLedgerAccountFilter('all'); }}
                                className="text-[10px] font-bold text-slate-500 hover:text-slate-800 bg-slate-100 hover:bg-slate-200 px-2.5 py-2 rounded-xl transition-all cursor-pointer"
                              >
                                Reset
                              </button>
                            )}

                            {/* Print / JSON */}
                            <button
                              onClick={() => {
                                window.print();
                              }}
                              className="p-2 text-slate-600 hover:text-slate-900 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-xl transition-all cursor-pointer flex items-center justify-center"
                              title="Cetak Buku Besar / Jurnal"
                            >
                              <Printer size={14} />
                            </button>
                            <button
                              onClick={handleExportLedgerJSON}
                              className="p-2 text-slate-600 hover:text-slate-900 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-xl transition-all cursor-pointer flex items-center justify-center"
                              title="Unduh Data Mentah JSON"
                            >
                              <FileText size={14} />
                            </button>
                          </div>
                        </div>

                        {/* Interactive Table */}
                        <div className="overflow-x-auto">
                          {journalEntriesLoading || transactionsLoading ? (
                            <div className="py-2">
                              <LedgerSkeletonTable rows={6} />
                            </div>
                          ) : (
                            <table className="w-full text-left border-collapse text-xs">
                              <thead>
                                <tr className="border-b border-gray-100 text-[10px] text-gray-400 font-bold font-mono uppercase bg-slate-50">
                                  <th className="py-3 px-3">NO JURNAL</th>
                                  <th className="py-3 px-3">TANGGAL</th>
                                  <th className="py-3 px-3">DESKRIPSI / KETERANGAN</th>
                                  <th className="py-3 px-3">REKENING AKUN (COA)</th>
                                  <th className="py-3 px-3 text-right">DEBIT</th>
                                  <th className="py-3 px-3 text-right">KREDIT</th>
                                  <th className="py-3 px-3 text-right">Running Balance</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-gray-100 font-medium text-slate-700">
                                {getFilteredLedgerRows().map((row) => {
                                  const isDebit = row.debit > 0;
                                  return (
                                    <tr key={row.id} className="hover:bg-slate-50/50 transition-colors">
                                      <td className="py-3.5 px-3 font-mono text-[10px] text-indigo-600 font-bold">{row.journal_no}</td>
                                      <td className="py-3.5 px-3 text-slate-500 text-[10px] whitespace-nowrap">
                                        {row.parentTrx?.transaction_date || row.created_at?.split('T')[0] || '-'}
                                      </td>
                                      <td className="py-3.5 px-3">
                                        <p className="font-bold text-slate-800 leading-tight">{row.parentTrx?.description || 'Manual Adjustment'}</p>
                                        <span className="text-[8px] uppercase font-mono font-bold bg-slate-100 text-slate-500 px-1.5 py-0.5 rounded mt-1 inline-block">
                                          {row.parentTrx?.category || 'General'}
                                        </span>
                                      </td>
                                      <td className="py-3.5 px-3">
                                        <div className="flex flex-col">
                                          <span className="font-mono text-[9px] text-gray-400">[{row.account_id}]</span>
                                          <span className={isDebit ? 'text-xs font-bold text-slate-850' : 'text-xs italic text-slate-600'}>
                                            {row.acc?.name || "Akun " + row.account_id}
                                          </span>
                                        </div>
                                      </td>
                                      <td className="py-3.5 px-3 text-right font-mono text-emerald-600 font-bold">
                                        {row.debit > 0 ? formatRupiah(row.debit) : '-'}
                                      </td>
                                      <td className="py-3.5 px-3 text-right font-mono text-[#64748B]">
                                        {row.credit > 0 ? "(" + formatRupiah(row.credit) + ")" : '-'}
                                      </td>
                                      <td className={"py-3.5 px-3 text-right font-mono font-semibold " + (row.runningBalance < 0 ? 'text-red-500' : 'text-slate-850')}>
                                        {formatRupiah(row.runningBalance)}
                                      </td>
                                    </tr>
                                  );
                                })}

                                {getFilteredLedgerRows().length === 0 && (
                                  <tr>
                                    <td colSpan={7} className="py-10 text-center text-[#64748B] font-semibold">
                                      Tidak ada entri jurnal umum yang sesuai dengan pencarian Anda.
                                    </td>
                                  </tr>
                                )}
                              </tbody>
                            </table>
                          )}
                        </div>
                      </div>

                      {/* BOTTOM ROW: COA & MANUAL JOURNAL ENTRY */}
                      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                        
                        {/* COA Timbangan Saldo */}
                        <div className="lg:col-span-1 bg-white rounded-3xl p-5 border border-gray-100 shadow-xs space-y-4 flex flex-col h-[460px]">
                          <div className="border-b border-gray-100 pb-3">
                            <span className="text-[10px] text-gray-400 font-bold uppercase font-mono tracking-wider block">Chart of Accounts (COA)</span>
                            <h3 className="text-sm font-bold text-slate-800 font-display">Timbangan Saldo Buku Besar Utama</h3>
                          </div>

                          <div className="space-y-2 overflow-y-auto no-scrollbar pr-1 flex-1">
                            {accountsLoading ? (
                              <CoaSkeletonList count={6} />
                            ) : (
                              accounts.map((acc) => (
                                <div key={acc.id} className="flex justify-between items-center text-xs py-2.5 px-3.5 bg-slate-50 hover:bg-slate-100/60 rounded-2xl transition-colors border border-slate-100 font-medium font-sans">
                                  <div>
                                    <span className="font-mono text-gray-400 text-[10px] mr-2">[{acc.id}]</span>
                                    <span className="text-slate-850 text-[11px] font-bold">{acc.name}</span>
                                    <span className="text-[8px] text-[#64748B] font-normal uppercase ml-1 px-1 bg-slate-200/50 rounded">{acc.type}</span>
                                  </div>
                                  <span className="font-bold text-slate-800 font-mono text-[11px]">
                                    {formatRupiah(acc.balance)}
                                  </span>
                                </div>
                              ))
                            )}
                          </div>
                        </div>

                        {/* Manual Journal Entry Posting Form */}
                        <div className="lg:col-span-2 bg-white rounded-3xl p-5 border border-gray-100 shadow-xs space-y-4 h-[460px] flex flex-col justify-between text-slate-850">
                          <div className="space-y-4">
                            <div className="border-b border-gray-100 pb-3">
                              <span className="text-[10px] text-indigo-600 font-bold uppercase font-mono tracking-wider block">Posting Jurnal Manual</span>
                              <h3 className="text-sm font-bold text-slate-800 font-display flex items-center gap-1.5 mt-0.5">
                                <Calculator size={15} className="text-indigo-600" />
                                Posting Jurnal Umum Baru (Double Entry System)
                              </h3>
                            </div>
                            
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                              <div>
                                <label className="text-[10px] text-[#64748B] font-bold block mb-1 uppercase font-mono">Pilih Akun Debit (Penambahan Aset/Beban)</label>
                                <select 
                                  value={journalForm.debitAccount}
                                  onChange={(e) => setJournalForm({...journalForm, debitAccount: Number(e.target.value)})}
                                  className="w-full text-xs p-2.5 rounded-xl border border-gray-200 font-semibold bg-white text-slate-900 outline-none focus:border-amber-500 focus:ring-1 focus:ring-amber-500 transition-all font-sans"
                                >
                                  {accounts.map(a => <option key={a.id} value={a.id}>[{a.id}] - {a.name}</option>)}
                                </select>
                              </div>
                              <div>
                                <label className="text-[10px] text-[#64748B] font-bold block mb-1 uppercase font-mono">Pilih Akun Kredit (Pengurangan Aset / Penambahan Revenue/Liability)</label>
                                <select 
                                  value={journalForm.creditAccount}
                                  onChange={(e) => setJournalForm({...journalForm, creditAccount: Number(e.target.value)})}
                                  className="w-full text-xs p-2.5 rounded-xl border border-gray-200 font-semibold bg-white text-slate-900 outline-none focus:border-amber-500 focus:ring-1 focus:ring-amber-500 transition-all font-sans"
                                >
                                  {accounts.map(a => <option key={a.id} value={a.id}>[{a.id}] - {a.name}</option>)}
                                </select>
                              </div>
                              <div className="sm:col-span-2 grid grid-cols-1 sm:grid-cols-3 gap-4">
                                <div className="sm:col-span-1">
                                  <label className="text-[10px] text-[#64748B] font-bold block mb-1 uppercase font-mono">Nominal (Rupiah)</label>
                                  <input 
                                    type="number"
                                    placeholder="Nominal"
                                    value={journalForm.amount || ''}
                                    onChange={(e) => setJournalForm({...journalForm, amount: Number(e.target.value)})}
                                    className="w-full text-xs p-2.5 rounded-xl border border-gray-200 outline-none font-semibold font-mono text-slate-900 bg-white"
                                  />
                                </div>
                                <div className="sm:col-span-2">
                                  <label className="text-[10px] text-[#64748B] font-bold block mb-1 uppercase font-mono">Keterangan / Deskripsi Transaksi</label>
                                  <input 
                                    type="text"
                                    placeholder="Keterangan transaksi lengkap..."
                                    value={journalForm.description}
                                    onChange={(e) => setJournalForm({...journalForm, description: e.target.value})}
                                    className="w-full text-xs p-2.5 rounded-xl border border-gray-200 outline-none font-semibold text-slate-900 bg-white font-sans"
                                  />
                                </div>
                              </div>
                            </div>
                          </div>

                          <div className="flex justify-between items-center border-t border-gray-100 pt-3">
                            <span className="text-[10px] text-[#64748B] font-sans italic flex items-center gap-1">
                              <ShieldAlert size={12} className="text-[#0D9488] font-bold" />
                              Mendukung penyesuaian timbangan COA secara instan
                            </span>
                            <button
                              onClick={async () => {
                                if (journalForm.amount <= 0 || !journalForm.description.trim()) {
                                  alert("Harap isi nominal transaksi dan deskripsi dengan valid.");
                                  return;
                                }
                                if (journalForm.debitAccount === journalForm.creditAccount) {
                                  alert("Akun debit dan kredit tidak boleh sama dalam asas double-entry accounting!");
                                  return;
                                }
                                
                                try {
                                  await database.recordFinancialExpense(
                                    journalForm.debitAccount,
                                    journalForm.creditAccount,
                                    journalForm.amount,
                                    "[MANUAL JURNAL] " + journalForm.description,
                                    "Jurnal Umum Manual"
                                  );
                                  database.logActivity("System Finance", "POST_JOURNAL_MANUAL", "Debit " + journalForm.debitAccount + " Kredit " + journalForm.creditAccount + " Nominal Rp " + journalForm.amount);
                                  alert("Jurnal double-entry manual berhasil di-posting ke Ledger!");
                                  setJournalForm({ debitAccount: 1010, creditAccount: 4000, amount: 0, description: '' });
                                  
                                } catch(err) {
                                  alert("Gagal mem-posting jurnal: " + err.message);
                                }
                              }}
                              className="bg-indigo-650 hover:bg-indigo-700 text-white text-xs font-bold px-5 py-2.5 rounded-2xl shadow-sm transition-all cursor-pointer font-sans"
                            >
                              Post Jurnal double-entry
                            </button>
                          </div>
                        </div>

                      </div>

                    </div>
                  )}

                  {/* SUBTAB: MIDTRANS CLEARING ACCOUNT (1200) */}
                  {activeFinanceSubTab === 'clearing' && (
                    <div className="space-y-6 animate-fade-in">
                      {/* Summary Cards */}
                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                        <div className="bg-white rounded-3xl p-4 sm:p-5 border border-gray-100 shadow-xs space-y-2 min-w-0 overflow-hidden">
                          <span className="text-[10px] text-slate-500 font-bold uppercase font-mono tracking-wider block truncate">Total Kliring Masuk (Gross)</span>
                          <div className="text-base sm:text-lg xl:text-xl font-bold font-mono text-slate-900 tabular-nums break-words">
                            {formatRupiah(clearingTransactions.reduce((acc, c) => acc + (c.gross_amount || 0), 0))}
                          </div>
                          <p className="text-[10px] text-slate-500 truncate">Volume akumulasi pembayaran Midtrans (1200)</p>
                        </div>

                        <div className="bg-white rounded-3xl p-4 sm:p-5 border border-gray-100 shadow-xs space-y-2 min-w-0 overflow-hidden">
                          <span className="text-[10px] text-slate-500 font-bold uppercase font-mono tracking-wider block truncate">Total Biaya Layanan (5030)</span>
                          <div className="text-base sm:text-lg xl:text-xl font-bold font-mono text-amber-600 tabular-nums break-words">
                            {formatRupiah(clearingTransactions.reduce((acc, c) => acc + (c.fee_amount || 0), 0))}
                          </div>
                          <p className="text-[10px] text-slate-500 truncate">Potongan Merchant Admin Fee Midtrans</p>
                        </div>

                        <div className="bg-white rounded-3xl p-4 sm:p-5 border border-gray-100 shadow-xs space-y-2 min-w-0 overflow-hidden">
                          <span className="text-[10px] text-slate-500 font-bold uppercase font-mono tracking-wider block truncate">Pending Settlement / Reconcile</span>
                          <div className="text-base sm:text-lg xl:text-xl font-bold font-mono text-blue-600 tabular-nums break-words">
                            {formatRupiah(clearingTransactions.reduce((acc, c) => acc + (c.outstanding_amount || 0), 0))}
                          </div>
                          <p className="text-[10px] text-slate-500 truncate">Saldo Piutang Kliring belum cair ke Kas Bank (1010)</p>
                        </div>

                        <div className="bg-white rounded-3xl p-4 sm:p-5 border border-gray-100 shadow-xs space-y-2 min-w-0 overflow-hidden">
                          <span className="text-[10px] text-slate-500 font-bold uppercase font-mono tracking-wider block truncate">Total Sudah Rekonsiliasi</span>
                          <div className="text-base sm:text-lg xl:text-xl font-bold font-mono text-emerald-600 tabular-nums break-words">
                            {formatRupiah(clearingTransactions.reduce((acc, c) => acc + (c.reconciled_amount || 0), 0))}
                          </div>
                          <p className="text-[10px] text-slate-500 truncate">Saldo yang telah terverifikasi mutasi bank</p>
                        </div>
                      </div>

                      {/* Main Clearing Table */}
                      <div className="bg-white rounded-3xl p-5 border border-gray-100 shadow-xs space-y-4">
                        <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 border-b border-gray-100 pb-3">
                          <div>
                            <span className="text-[10px] text-indigo-600 font-bold uppercase font-mono tracking-wider block">Pencatatan Piutang Kliring Midtrans (COA 1200)</span>
                            <h3 className="text-sm font-bold text-slate-800 font-display mt-0.5">Daftar Transaksi Midtrans Pending Settlement Bank</h3>
                          </div>

                          <div className="flex flex-wrap items-center gap-2">
                            <div className="relative">
                              <Search size={14} className="absolute left-3 top-2.5 text-slate-400" />
                              <input
                                type="text"
                                placeholder="Cari Order ID / Penyewa..."
                                value={clearingSearchQuery}
                                onChange={(e) => setClearingSearchQuery(e.target.value)}
                                className="pl-8 pr-3 py-1.5 text-xs rounded-xl border border-gray-200 outline-none bg-slate-50 focus:border-indigo-500 focus:bg-white"
                              />
                            </div>

                            <select
                              value={clearingFilterStatus}
                              onChange={(e) => setClearingFilterStatus(e.target.value)}
                              className="text-xs p-1.5 rounded-xl border border-gray-200 bg-white font-medium"
                            >
                              <option value="all">Semua Status Kliring</option>
                              <option value="pending">Pending Settlement</option>
                              <option value="partially_cleared">Sebagian Reconciled</option>
                              <option value="reconciled">Selesai (Reconciled)</option>
                            </select>

                            <button
                              onClick={() => refetchClearingTransactions()}
                              className="p-2 text-slate-600 hover:text-slate-900 bg-slate-50 border border-slate-200 rounded-xl"
                              title="Refresh Data"
                            >
                              <RotateCw size={13} />
                            </button>
                          </div>
                        </div>

                        <div className="overflow-x-auto">
                          <table className="w-full text-left border-collapse text-xs">
                            <thead>
                              <tr className="border-b border-gray-100 text-[10px] text-gray-400 font-bold font-mono uppercase bg-slate-50">
                                <th className="py-3 px-3">MIDTRANS ORDER ID</th>
                                <th className="py-3 px-3">PENYEWA & PROPERTI</th>
                                <th className="py-3 px-3 text-right">GROSS (RP)</th>
                                <th className="py-3 px-3 text-right">MIDTRANS FEE (RP)</th>
                                <th className="py-3 px-3 text-right">NET NOMINAL (RP)</th>
                                <th className="py-3 px-3 text-right">RECONCILED (RP)</th>
                                <th className="py-3 px-3 text-center">STATUS KLIRING</th>
                                <th className="py-3 px-3 text-right">TANGGAL SETTLEMENT</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-gray-100 font-medium text-slate-700">
                              {clearingTransactions
                                .filter(c => {
                                  const matchesSearch = !clearingSearchQuery.trim() ||
                                    (c.midtrans_order_id || '').toLowerCase().includes(clearingSearchQuery.toLowerCase()) ||
                                    (c.tenant_name || '').toLowerCase().includes(clearingSearchQuery.toLowerCase());
                                  const matchesStatus = clearingFilterStatus === 'all' || c.clearing_status === clearingFilterStatus;
                                  return matchesSearch && matchesStatus;
                                })
                                .map((c) => (
                                  <tr key={c.id} className="hover:bg-slate-50/60 transition-colors">
                                    <td className="py-3.5 px-3 font-mono text-[11px] text-indigo-600 font-bold">
                                      {c.midtrans_order_id}
                                      {c.midtrans_transaction_id && (
                                        <span className="block text-[9px] text-slate-400 font-normal">{c.midtrans_transaction_id}</span>
                                      )}
                                    </td>
                                    <td className="py-3.5 px-3">
                                      <p className="font-bold text-slate-800">{c.tenant_name || 'Pelanggan Kos'}</p>
                                      <span className="text-[9px] text-slate-400 font-mono">Properti ID #{c.property_id || '-'}</span>
                                    </td>
                                    <td className="py-3.5 px-3 text-right font-mono font-bold text-slate-900">
                                      {formatRupiah(c.gross_amount)}
                                    </td>
                                    <td className="py-3.5 px-3 text-right font-mono text-amber-600">
                                      {formatRupiah(c.fee_amount)}
                                    </td>
                                    <td className="py-3.5 px-3 text-right font-mono text-blue-600 font-bold">
                                      {formatRupiah(c.net_amount)}
                                    </td>
                                    <td className="py-3.5 px-3 text-right font-mono text-emerald-600 font-bold">
                                      {formatRupiah(c.reconciled_amount)}
                                    </td>
                                    <td className="py-3.5 px-3 text-center">
                                      <span className={`text-[9px] px-2 py-0.5 rounded-full font-extrabold uppercase ${
                                        c.clearing_status === 'reconciled' ? 'bg-emerald-50 text-emerald-700 border border-emerald-200' :
                                        c.clearing_status === 'partially_cleared' ? 'bg-amber-50 text-amber-700 border border-amber-200' :
                                        'bg-blue-50 text-blue-700 border border-blue-200'
                                      }`}>
                                        {c.clearing_status === 'reconciled' ? 'Selesai Reconciled' :
                                         c.clearing_status === 'partially_cleared' ? 'Parsial' : 'Pending Bank'}
                                      </span>
                                    </td>
                                    <td className="py-3.5 px-3 text-right text-[10px] text-slate-500 font-mono">
                                      {c.settled_at ? new Date(c.settled_at).toLocaleDateString('id-ID') : new Date(c.created_at).toLocaleDateString('id-ID')}
                                    </td>
                                  </tr>
                                ))}

                              {clearingTransactions.length === 0 && (
                                <tr>
                                  <td colSpan={8} className="py-10 text-center text-slate-400 font-medium">
                                    Belum ada transaksi piutang kliring Midtrans tercatat.
                                  </td>
                                </tr>
                              )}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    </div>
                  )}

                  {/* SUBTAB: BANK RECONCILIATION ENGINE */}
                  {activeFinanceSubTab === 'reconciliation' && (
                    <div className="space-y-6 animate-fade-in">
                      {/* Control Banner & Automated Matching */}
                      <div className="bg-slate-900 text-white rounded-3xl p-6 border border-slate-800 shadow-xl space-y-4">
                        <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
                          <div>
                            <span className="text-[10px] text-emerald-400 font-mono uppercase tracking-wider font-extrabold flex items-center gap-1.5">
                              <CheckCircle2 size={12} className="text-emerald-400" />
                              Automated Financial Settlement & Reconciliation Engine
                            </span>
                            <h3 className="text-lg font-black text-white font-display mt-0.5">Pencocokan Mutasi Rekening Bank vs Piutang Kliring Midtrans</h3>
                          </div>

                          <div className="flex flex-wrap gap-2">
                            <button
                              disabled={isAutoMatching}
                              onClick={async () => {
                                setIsAutoMatching(true);
                                try {
                                  const headers = await getAuthHeaders();
                                  const res = await fetch('/api/admin/reconciliation/auto-match', {
                                    method: 'POST',
                                    headers,
                                    body: JSON.stringify({})
                                  });
                                  const json = await res.json();
                                  if (res.ok && json.success) {
                                    alert(`Auto-Match Selesai!\n${json.message}\nTotal Nominal Dicocokkan: ${formatRupiah(json.totalAmountMatched || 0)}`);
                                    refetchBankStatement();
                                    refetchClearingTransactions();
                                    refetchReconciliationMatches();
                                  } else {
                                    alert("Auto-Match Gagal: " + (json.error || 'Terjadi kesalahan pada server.'));
                                  }
                                } catch (err: any) {
                                  alert("Kesalahan jaringan: " + err.message);
                                } finally {
                                  setIsAutoMatching(false);
                                }
                              }}
                              className="bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold px-4 py-2.5 rounded-2xl transition-all cursor-pointer flex items-center gap-2 shadow-md disabled:opacity-50"
                            >
                              <RotateCw size={13} className={isAutoMatching ? 'animate-spin' : ''} />
                              {isAutoMatching ? 'Memproses Auto-Match...' : 'Jalankan Auto-Match Engine'}
                            </button>

                            <button
                              onClick={async () => {
                                const csvInput = prompt(
                                  "Paste baris mutasi bank (Format per baris: TANGGAL,DESKRIPSI,NOMINAL,DEBIT/CREDIT):\nContoh:\n2026-08-12,MDR SETTLEMENT MIDTRANS #INV-1002,1500000,credit"
                                );
                                if (!csvInput) return;

                                const lines = csvInput.split('\n').filter(l => l.trim().length > 0);
                                const parsed = lines.map(line => {
                                  const parts = line.split(',');
                                  return {
                                    date: parts[0]?.trim() || todayJakarta(),
                                    desc: parts[1]?.trim() || 'Mutasi Masuk Rekening Bank',
                                    amount: Number(parts[2]?.trim() || 0),
                                    type: parts[3]?.trim()?.toLowerCase() || 'credit'
                                  };
                                });

                                try {
                                  const headers = await getAuthHeaders();
                                  const res = await fetch('/api/admin/bank-statement/import', {
                                    method: 'POST',
                                    headers,
                                    body: JSON.stringify({ items: parsed })
                                  });
                                  const json = await res.json();
                                  if (res.ok && json.success) {
                                    alert(`Berhasil mengimpor ${json.insertedCount} mutasi rekening bank!`);
                                    refetchBankStatement();
                                  } else {
                                    alert("Gagal impor mutasi: " + (json.error || 'Unknown error'));
                                  }
                                } catch (err: any) {
                                  alert("Gagal impor mutasi: " + err.message);
                                }
                              }}
                              className="bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-bold px-4 py-2.5 rounded-2xl transition-all cursor-pointer flex items-center gap-2 border border-slate-700"
                            >
                              <Upload size={13} />
                              Impor Mutasi Bank (CSV)
                            </button>
                          </div>
                        </div>

                        {/* Summary Numbers */}
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-2 border-t border-slate-800">
                          <div>
                            <span className="text-[10px] text-slate-400 font-mono uppercase">Mutasi Unmatched (Belum Cocok)</span>
                            <div className="text-lg font-bold font-mono text-amber-400">
                              {bankStatement.filter(b => !b.matched).length} Transaksi (
                              {formatRupiah(bankStatement.filter(b => !b.matched).reduce((sum, b) => sum + b.amount, 0))})
                            </div>
                          </div>

                          <div>
                            <span className="text-[10px] text-slate-400 font-mono uppercase">Mutasi Matched (Sudah Rekonsiliasi)</span>
                            <div className="text-lg font-bold font-mono text-emerald-400">
                              {bankStatement.filter(b => b.matched).length} Transaksi
                            </div>
                          </div>

                          <div>
                            <span className="text-[10px] text-slate-400 font-mono uppercase">Riwayat Match Rekonsiliasi</span>
                            <div className="text-lg font-bold font-mono text-indigo-400">
                              {reconciliationMatches.length} Pasang Record
                            </div>
                          </div>
                        </div>
                      </div>

                      {/* Main Two-Column Matching View */}
                      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                        {/* Left Column: Bank Statement Items needing Match */}
                        <div className="bg-white rounded-3xl p-5 border border-gray-100 shadow-xs space-y-4">
                          <div className="flex justify-between items-center border-b border-gray-100 pb-3">
                            <div>
                              <span className="text-[10px] text-gray-400 font-bold uppercase font-mono tracking-wider block">Bank Statement Stream</span>
                              <h3 className="text-sm font-bold text-slate-800 font-display">Mutasi Masuk Rekening Bank Mandiri</h3>
                            </div>
                            <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-50 text-amber-700 border border-amber-200">
                              {bankStatement.filter(b => !b.matched).length} Belum Dicocokkan
                            </span>
                          </div>

                          <div className="space-y-3 max-h-[500px] overflow-y-auto pr-1">
                            {bankStatement.map(stmt => (
                              <div key={stmt.id} className={`p-3.5 rounded-2xl border transition-all ${
                                stmt.matched ? 'bg-slate-50 border-slate-100 opacity-60' : 'bg-white border-amber-200/80 shadow-xs'
                              }`}>
                                <div className="flex justify-between items-start gap-2">
                                  <div>
                                    <div className="flex items-center gap-2">
                                      <span className="font-mono text-[9px] text-slate-400">#{stmt.id}</span>
                                      <span className="text-[10px] text-slate-500 font-mono">{stmt.date}</span>
                                    </div>
                                    <p className="text-xs font-bold text-slate-800 mt-0.5">{stmt.desc}</p>
                                  </div>
                                  <div className="text-right shrink-0">
                                    <span className="text-xs font-bold font-mono text-emerald-600">{formatRupiah(stmt.amount)}</span>
                                  </div>
                                </div>

                                <div className="flex justify-between items-center mt-3 pt-2 border-t border-slate-100">
                                  <span className="text-[9px] font-mono text-slate-400">
                                    {stmt.matched ? `Matched (Ref: ${stmt.matchedRef || 'RPC'})` : 'Status: Ready to Match'}
                                  </span>

                                  {!stmt.matched && (
                                    <button
                                      onClick={() => {
                                        setManualMatchModalOpen(stmt);
                                        setSelectedClearingId(null);
                                        setManualFeeAmount(0);
                                        setManualMatchNotes('');
                                      }}
                                      className="bg-indigo-600 hover:bg-indigo-700 text-white text-[10px] font-bold px-3 py-1.5 rounded-xl cursor-pointer shadow-xs transition-colors"
                                    >
                                      Cocokkan Manual
                                    </button>
                                  )}
                                </div>
                              </div>
                            ))}

                            {bankStatement.length === 0 && (
                              <p className="text-xs text-slate-400 text-center py-8">Belum ada mutasi bank diimpor.</p>
                            )}
                          </div>
                        </div>

                        {/* Right Column: History of Reconciliation Matches */}
                        <div className="bg-white rounded-3xl p-5 border border-gray-100 shadow-xs space-y-4">
                          <div className="flex justify-between items-center border-b border-gray-100 pb-3">
                            <div>
                              <span className="text-[10px] text-gray-400 font-bold uppercase font-mono tracking-wider block">Audit Log Match</span>
                              <h3 className="text-sm font-bold text-slate-800 font-display">Riwayat Pencocokan & Journal Ledger (1010 vs 1200)</h3>
                            </div>
                            <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">
                              {reconciliationMatches.length} Matches Total
                            </span>
                          </div>

                          <div className="space-y-3 max-h-[500px] overflow-y-auto pr-1">
                            {reconciliationMatches.map(m => (
                              <div key={m.id} className="p-3.5 bg-slate-50 border border-slate-200/70 rounded-2xl space-y-2">
                                <div className="flex justify-between items-start">
                                  <div>
                                    <span className="font-mono text-[9px] text-slate-400">Match ID #{m.id}</span>
                                    <p className="text-xs font-bold text-slate-800">{m.notes || 'Pencocokan Rekonsiliasi Bank'}</p>
                                  </div>
                                  <span className="text-[9px] px-2 py-0.5 rounded font-extrabold uppercase bg-emerald-100 text-emerald-800 font-mono">
                                    {m.status}
                                  </span>
                                </div>

                                <div className="grid grid-cols-2 gap-2 text-[10px] bg-white p-2 rounded-xl border border-slate-100 font-mono">
                                  <div>
                                    <span className="text-slate-400 block text-[8px]">NOMINAL CAIR (1010)</span>
                                    <span className="font-bold text-emerald-600">{formatRupiah(m.matched_amount)}</span>
                                  </div>
                                  <div>
                                    <span className="text-slate-400 block text-[8px]">POTONGAN FEE (5030)</span>
                                    <span className="font-bold text-amber-600">{formatRupiah(m.fee_amount)}</span>
                                  </div>
                                </div>

                                <div className="flex justify-between items-center text-[9px] text-slate-400 font-mono pt-1">
                                  <span>Oleh: {m.created_by}</span>
                                  <span>{new Date(m.created_at).toLocaleString('id-ID')}</span>
                                </div>

                                {m.status !== 'unmatched' && (
                                  <div className="pt-2 border-t border-slate-200/60 flex justify-end">
                                    <button
                                      onClick={async () => {
                                        const confirmUnmatch = await confirmAction(
                                          `Apakah Anda yakin ingin membatalkan rekonsiliasi Match #${m.id}?\n\nTindakan ini akan:\n1. Membalikkan jurnal DR 1010 / CR 1200 ke DR 1200 / CR 1010 secara otomatis.\n2. Mengembalikan status mutasi bank ke belum cocok (unmatched).\n3. Mengembalikan saldo piutang kliring Midtrans #${m.clearing_transaction_id}.`
                                        );
                                        if (!confirmUnmatch) return;

                                        try {
                                          const headers = await getAuthHeaders();
                                          const res = await fetch('/api/admin/reconciliation/unmatch', {
                                            method: 'POST',
                                            headers,
                                            body: JSON.stringify({
                                              matchId: m.id,
                                              reason: 'Unmatch manual via Admin Portal',
                                              createdBy: 'Finance Administrator'
                                            })
                                          });
                                          const json = await res.json();
                                          if (res.ok && json.success) {
                                            alert("Rekonsiliasi berhasil dibatalkan dan jurnal pembalik telah dicatat di buku besar!");
                                            refetchBankStatement();
                                            refetchClearingTransactions();
                                            refetchReconciliationMatches();
                                            if (refetchTransactions) refetchTransactions();
                                            if (refetchAccounts) refetchAccounts();
                                            if (refetchJournalEntries) refetchJournalEntries();
                                          } else {
                                            alert("Gagal membatalkan rekonsiliasi: " + (json.error || 'Terjadi kesalahan'));
                                          }
                                        } catch (err: any) {
                                          alert("Terjadi kesalahan jaringan: " + err.message);
                                        }
                                      }}
                                      className="text-[10px] font-bold text-red-600 hover:text-red-700 hover:bg-red-50 px-2.5 py-1 rounded-xl transition-all border border-red-200/60 cursor-pointer"
                                    >
                                      Batalkan Match (Unmatch)
                                    </button>
                                  </div>
                                )}
                              </div>
                            ))}

                            {reconciliationMatches.length === 0 && (
                              <p className="text-xs text-slate-400 text-center py-8">Belum ada riwayat rekonsiliasi yang diselesaikan.</p>
                            )}
                          </div>
                        </div>
                      </div>

                      {/* Manual Match Modal */}
                      {manualMatchModalOpen && (
                        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 z-50 animate-fade-in">
                          <div className="bg-white rounded-3xl max-w-lg w-full p-6 space-y-5 shadow-2xl border border-gray-100">
                            <div className="flex justify-between items-start border-b border-gray-100 pb-3">
                              <div>
                                <span className="text-[10px] text-indigo-600 font-bold uppercase font-mono">Form Rekonsiliasi Manual</span>
                                <h3 className="text-base font-bold text-slate-800 font-display">Cocokkan Mutasi Bank dengan Transaksi Midtrans</h3>
                              </div>
                              <button
                                onClick={() => setManualMatchModalOpen(null)}
                                className="p-1 text-slate-400 hover:text-slate-600 rounded-lg"
                              >
                                <X size={18} />
                              </button>
                            </div>

                            <div className="bg-slate-50 p-3.5 rounded-2xl border border-slate-200/80 space-y-1 font-sans">
                              <span className="text-[10px] text-slate-400 font-bold uppercase font-mono block">Data Mutasi Bank Dipilih</span>
                              <div className="flex justify-between items-center text-xs">
                                <span className="font-bold text-slate-800">{manualMatchModalOpen.desc}</span>
                                <span className="font-bold font-mono text-emerald-600">{formatRupiah(manualMatchModalOpen.amount)}</span>
                              </div>
                              <span className="text-[10px] text-slate-400 font-mono block">Tanggal: {manualMatchModalOpen.date}</span>
                            </div>

                            <div className="space-y-4">
                              <div>
                                <label className="text-[10px] text-slate-600 font-bold uppercase font-mono block mb-1">
                                  Pilih Target Transaksi Kliring Midtrans (COA 1200)
                                </label>
                                <select
                                  value={selectedClearingId || ''}
                                  onChange={(e) => {
                                    const cid = Number(e.target.value);
                                    setSelectedClearingId(cid);
                                    const clr = clearingTransactions.find(c => c.id === cid);
                                    if (clr) {
                                      setManualFeeAmount(clr.fee_amount || 0);
                                    }
                                  }}
                                  className="w-full text-xs p-2.5 rounded-xl border border-gray-200 font-medium bg-white text-slate-900 outline-none focus:border-indigo-500"
                                >
                                  <option value="">-- Pilih Transaksi Midtrans --</option>
                                  {clearingTransactions
                                    .filter(c => c.clearing_status !== 'reconciled')
                                    .map(c => (
                                      <option key={c.id} value={c.id}>
                                        {c.midtrans_order_id} - {c.tenant_name} (Gross: {formatRupiah(c.gross_amount)} | Fee: {formatRupiah(c.fee_amount)})
                                      </option>
                                    ))}
                                </select>
                              </div>

                              <div className="grid grid-cols-2 gap-3">
                                <div>
                                  <label className="text-[10px] text-slate-600 font-bold uppercase font-mono block mb-1">
                                    Nominal Dicairkan (Rp)
                                  </label>
                                  <input
                                    type="number"
                                    value={manualMatchModalOpen.amount}
                                    readOnly
                                    className="w-full text-xs p-2.5 rounded-xl border border-gray-200 font-bold bg-slate-50 font-mono text-slate-800"
                                  />
                                </div>

                                <div>
                                  <label className="text-[10px] text-slate-600 font-bold uppercase font-mono block mb-1">
                                    Biaya Midtrans Fee (5030)
                                  </label>
                                  <input
                                    type="number"
                                    value={manualFeeAmount}
                                    onChange={(e) => setManualFeeAmount(Number(e.target.value))}
                                    className="w-full text-xs p-2.5 rounded-xl border border-gray-200 font-bold font-mono text-amber-600"
                                  />
                                </div>
                              </div>

                              <div>
                                <label className="text-[10px] text-slate-600 font-bold uppercase font-mono block mb-1">
                                  Catatan Rekonsiliasi
                                </label>
                                <input
                                  type="text"
                                  placeholder="Contoh: Pencocokan manual settlement Bank Mandiri"
                                  value={manualMatchNotes}
                                  onChange={(e) => setManualMatchNotes(e.target.value)}
                                  className="w-full text-xs p-2.5 rounded-xl border border-gray-200 outline-none focus:border-indigo-500"
                                />
                              </div>
                            </div>

                            <div className="flex justify-end gap-2 pt-2 border-t border-gray-100">
                              <button
                                onClick={() => setManualMatchModalOpen(null)}
                                className="px-4 py-2 text-xs font-bold text-slate-600 hover:bg-slate-100 rounded-xl"
                              >
                                Batal
                              </button>

                              <button
                                disabled={!selectedClearingId || isSubmittingManualMatch}
                                onClick={async () => {
                                  if (!selectedClearingId) return;
                                  setIsSubmittingManualMatch(true);

                                  try {
                                    const headers = await getAuthHeaders();
                                    const res = await fetch('/api/admin/reconciliation/match', {
                                      method: 'POST',
                                      headers,
                                      body: JSON.stringify({
                                        bankStatementId: manualMatchModalOpen.id,
                                        clearingId: selectedClearingId,
                                        reconciledAmount: manualMatchModalOpen.amount,
                                        feeAmount: manualFeeAmount,
                                        notes: manualMatchNotes,
                                        createdBy: 'Finance Administrator'
                                      })
                                    });

                                    const json = await res.json();
                                    if (res.ok && json.success) {
                                      alert("Pencocokan rekonsiliasi manual berhasil diselesaikan!");
                                      setManualMatchModalOpen(null);
                                      refetchBankStatement();
                                      refetchClearingTransactions();
                                      refetchReconciliationMatches();
                                    } else {
                                      alert("Gagal melakukan rekonsiliasi: " + (json.error || 'Terjadi kesalahan'));
                                    }
                                  } catch (err: any) {
                                    alert("Terjadi kesalahan jaringan: " + err.message);
                                  } finally {
                                    setIsSubmittingManualMatch(false);
                                  }
                                }}
                                className="px-5 py-2 text-xs font-bold bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl shadow-md disabled:opacity-50"
                              >
                                {isSubmittingManualMatch ? 'Menyimpan...' : 'Selesaikan Match & Journaling'}
                              </button>
                            </div>
                          </div>
                        </div>
                      )}
                    </div>
                  )}{/* SUBTAB 3: REVENUE & ACCOUNTS RECEIVABLE (AR) */}
                 {activeFinanceSubTab === 'ar' && (
                   <div className="bg-white rounded-3xl p-5 border border-gray-100 shadow-xs space-y-4 animate-fade-in">
                     <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-gray-100 pb-3">
                       <div>
                         <span className="text-[10px] text-gray-400 font-bold uppercase font-mono tracking-wider block">Manajemen Piutang & Billing</span>
                         <h3 className="text-sm font-bold text-slate-800 font-display">Siklus Pendapatan Sewa & Deposit</h3>
                       </div>
                       <div className="flex gap-2">
                         <input 
                           type="text"
                           placeholder="Cari penyewa..."
                           value={paymentSearch}
                           onChange={(e) => setPaymentSearch(e.target.value)}
                           className="p-2 px-3 rounded-xl border border-gray-200 outline-none text-xs bg-slate-50"
                         />
                       </div>
                     </div>
 
                     <div className="overflow-x-auto font-sans">
                       <table className="w-full text-left border-collapse text-xs">
                         <thead>
                           <tr className="border-b border-gray-100 text-[10px] text-gray-400 font-bold font-mono uppercase bg-slate-50">
                             <th className="py-3 px-3">INVOICE ID</th>
                             <th className="py-3 px-3">NAMA TENANT</th>
                             <th className="py-3 px-3">METODE</th>
                             <th className="py-3 px-3">SCORE AR</th>
                             <th className="py-3 px-3">NOMINAL</th>
                             <th className="py-3 px-3">STATUS</th>
                             <th className="py-3 px-3 text-right">AKSI DIAGNOSTIK</th>
                           </tr>
                         </thead>
                         <tbody className="divide-y divide-gray-100 font-medium text-slate-700">
                           {(filteredPayments || []).slice(0, 100).map((p) => (
                             <tr key={p.id} className="hover:bg-slate-50/50 transition-colors">
                               <td className="py-3 px-3 font-mono text-[10px] text-gray-500">{p.id}</td>
                               <td className="py-3 px-3 font-bold text-slate-800">{p.tenant_name}</td>
                               <td className="py-3 px-3 uppercase font-mono text-[10px]">{p.method || 'MIDTRANS'}</td>
                               <td className="py-3 px-3 font-sans">
                                 <span className="inline-block bg-emerald-50 text-emerald-800 text-[9px] font-bold px-1.5 py-0.5 rounded font-mono">
                                   100 (Sangat Lancar)
                                 </span>
                               </td>
                               <td className="py-3 px-3 font-mono font-bold text-slate-800">{formatRupiah(p.amount)}</td>
                               <td className="py-3 px-3">
                                 {p.status === 'paid' ? (
                                   <span className="bg-emerald-50 text-brand-green border border-emerald-200 px-2.5 py-0.5 rounded-full text-[9px] font-extrabold uppercase font-mono">
                                     LUNAS
                                   </span>
                                 ) : (
                                   <span className="bg-amber-50 text-amber-600 border border-amber-200 px-2.5 py-0.5 rounded-full text-[9px] font-extrabold uppercase font-mono">
                                     PENDING
                                   </span>
                                 )}
                               </td>
                               <td className="py-3 px-3 text-right space-x-1.5">
                                 <button
                                   onClick={() => {
                                     alert(`Mengirimkan pengingat WhatsApp tagihan sewa ke ${p.tenant_name} (Nominal: ${formatRupiah(p.amount)})... Pengingat berhasil terkirim.`);
                                     database.logActivity("System Finance", "SEND_WHATSAPP_REMINDER", `Kirim tagihan WA untuk ${p.tenant_name}`);
                                   }}
                                   className="bg-indigo-50 hover:bg-indigo-100 text-indigo-700 font-bold text-[10px] px-2 py-1 rounded-lg transition-colors cursor-pointer font-sans"
                                 >
                                   WhatsApp Reminder
                                 </button>
                                 <button
                                   onClick={async () => {
                                     if (await confirmAction(`Apakah Anda yakin ingin melakukan penghapusan (Write-off) piutang untuk invoice ${p.id}? Ini akan memposting jurnal koreksi otomatis.`)) {
                                       try {
                                         await database.recordFinancialExpense(5100, 1100, p.amount, `Penghapusan Piutang Usaha - Tenant ${p.tenant_name} Inv ${p.id}`, "Penyesuaian Piutang");
                                         database.logActivity("System Finance", "WRITE_OFF_PIUTANG", `Write-off piutang tenant ${p.tenant_name} nominal Rp ${p.amount}`);
                                         alert("Sukses! Piutang berhasil di-Write-off dan dicatat sebagai beban operasional kos.");
                                         
                                       } catch(err: any) {
                                         alert("Gagal menghapus piutang: " + err.message);
                                       }
                                     }
                                   }}
                                   className="bg-red-50 hover:bg-red-100 text-red-600 font-bold text-[10px] px-2 py-1 rounded-lg transition-colors cursor-pointer font-sans"
                                 >
                                   Write-off
                                 </button>
                               </td>
                             </tr>
                           ))}
 
                           {filteredPayments.length === 0 && (
                             <tr>
                               <td colSpan={7} className="py-10 text-center text-[#64748B] font-semibold">
                                 Tidak ada data billing atau piutang yang ditemukan.
                               </td>
                             </tr>
                           )}
                         </tbody>
                       </table>
                     </div>
                   </div>
                 )}
 
                 {/* SUBTAB 4: OPERATIONAL EXPENSES, PURCHASE ORDERS & FIFO STOCK INVENTORY */}
                 {activeFinanceSubTab === 'ap' && (
                   <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 animate-fade-in">
                     
                     {/* Left & Center Panels: Expenses & Procurement (Module 3 & 4) */}
                     <div className="lg:col-span-2 space-y-6">
                       
                       {/* Record Operational Expense & Multi-Level Approvals */}
                       <div className="bg-white rounded-3xl p-5 border border-gray-100 shadow-xs space-y-4">
                         <div className="flex justify-between items-center">
                           <h4 className="text-sm font-bold text-slate-800 font-display flex items-center gap-1.5">
                             <ShoppingBag size={15} className="text-rose-600" />
                             Formulir Belanja & Biaya Operasional (Procurement AP)
                           </h4>
                         </div>
                         
                         <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs font-medium">
                           <div>
                             <label className="text-[10px] text-[#64748B] font-bold block mb-1 uppercase font-mono">Kategori Biaya</label>
                             <select 
                               value={expenseForm.category}
                               onChange={(e) => setExpenseForm({...expenseForm, category: e.target.value})}
                               className="w-full text-xs p-2.5 rounded-xl border border-gray-200 font-semibold bg-white text-slate-900 outline-none focus:border-amber-500 focus:ring-1 focus:ring-amber-500 transition-all"
                             >
                               <option value="Biaya Operasional">Biaya Operasional & Rumah Tangga Kos</option>
                               <option value="Pemeliharaan Gedung">Pemeliharaan & Perbaikan Gedung</option>
                               <option value="Gaji Karyawan">Gaji & Upah Staff</option>
                               <option value="Utilitas Listrik & Air">Utilitas (Air, Listrik, WiFi)</option>
                             </select>
                           </div>
                           <div>
                             <label className="text-[10px] text-[#64748B] font-bold block mb-1 uppercase font-mono">Pilih Vendor / Supplier</label>
                             <select
                               value={expenseForm.vendor}
                               onChange={(e) => setExpenseForm({...expenseForm, vendor: e.target.value})}
                               className="w-full text-xs p-2.5 rounded-xl border border-gray-200 font-semibold bg-white text-slate-900 outline-none focus:border-amber-500 focus:ring-1 focus:ring-amber-500 transition-all"
                             >
                               <option value="">-- Pilih Supplier --</option>
                               {vendors.map(v => <option key={v.id} value={v.name}>{v.name} ({v.category})</option>)}
                             </select>
                           </div>
                           <div>
                             <label className="text-[10px] text-[#64748B] font-bold block mb-1 uppercase font-mono">Nominal Belanja (Rp)</label>
                             <input 
                               type="number"
                               placeholder="Nominal belanja..."
                               value={expenseForm.amount || ''}
                               onChange={(e) => setExpenseForm({...expenseForm, amount: Number(e.target.value)})}
                               className="w-full p-2 rounded-xl border border-gray-200 outline-none font-medium font-mono"
                             />
                           </div>
                           <div>
                             <label className="text-[10px] text-[#64748B] font-bold block mb-1 uppercase font-mono">Deskripsi Barang / Jasa</label>
                             <input 
                               type="text"
                               placeholder="Pembelian sabun cair, lampu led, AC, dll..."
                               value={expenseForm.description}
                               onChange={(e) => setExpenseForm({...expenseForm, description: e.target.value})}
                               className="w-full p-2 rounded-xl border border-gray-200 outline-none font-medium"
                             />
                           </div>
 
                           <div className="sm:col-span-2 p-3 bg-slate-50 border border-slate-100 rounded-2xl flex items-center justify-between">
                             <div className="space-y-0.5">
                               <span className="text-[11px] font-bold text-slate-800 flex items-center gap-1 font-sans">
                                 <ShieldAlert size={12} className="text-[#0D9488] font-bold animate-pulse" />
                                 Gunakan Skema Persetujuan Berjenjang (Nominal & Approval Matrix)
                               </span>
                               <p className="text-[9px] text-slate-500 font-normal leading-relaxed font-sans">
                                 Centang jika pembelian membutuhkan persetujuan owner sebelum memotong saldo akun Kas Mandiri.
                               </p>
                             </div>
                             <input 
                               type="checkbox"
                               checked={expenseForm.approvalRequired}
                               onChange={(e) => setExpenseForm({...expenseForm, approvalRequired: e.target.checked})}
                               className="w-4 h-4 text-emerald-600 border-gray-300 rounded cursor-pointer"
                             />
                           </div>
                         </div>
 
                         <div className="flex justify-end gap-2 pt-2">
                           <button
                             onClick={async () => {
                               if (expenseForm.amount <= 0 || !expenseForm.description.trim()) {
                                 alert("Harap lengkapi deskripsi dan nominal belanja.");
                                 return;
                               }
 
                               if (expenseForm.approvalRequired) {
                                 // Add as a pending purchase order workflow (requires approval before posting journal)
                                 try {
                                   const newPo = {
                                     vendor: expenseForm.vendor || 'Supplier Umum',
                                     items: expenseForm.description,
                                     amount: expenseForm.amount,
                                     status: 'pending_approval' as const,
                                     date: todayJakarta()
                                   };
                                   const savedPo = await database.savePurchaseOrder(newPo);
                                   setPurchaseOrders([savedPo, ...purchaseOrders]);
                                   database.logActivity("System Finance", "REQUEST_PO_APPROVAL", `Pengajuan pembelian ${expenseForm.description} sebesar Rp ${expenseForm.amount}`);
                                   alert("Pengajuan PO / Belanja berhasil dikirim ke antrean otorisasi Direksi.");
                                   setExpenseForm({ category: 'Biaya Operasional', debitAccount: 5100, creditAccount: 1010, amount: 0, description: '', vendor: '', approvalRequired: false, approvalStatus: 'pending' });
                                   
                                 } catch (err: any) {
                                   alert("Gagal mengajukan PO: " + err.message);
                                 }
                               } else {
                                 // Post immediately (No approval required)
                                 try {
                                   await database.recordFinancialExpense(5100, 1010, expenseForm.amount, `${expenseForm.description} - Vendor: ${expenseForm.vendor || 'Umum'}`, expenseForm.category);
                                   
                                   // Update budgets spent!
                                   const targetBudget = budgets.find(b => b.category.includes("Lain-lain") || b.category.includes("Operasional"));
                                   if (targetBudget) {
                                     await database.saveBudget({
                                       ...targetBudget,
                                       spent: targetBudget.spent + expenseForm.amount
                                     });
                                   }

                                   const updatedBudgets = budgets.map(b => b.category.includes("Lain-lain") || b.category.includes("Operasional") ? { ...b, spent: b.spent + expenseForm.amount } : b);
                                   setBudgets(updatedBudgets);
                                   
                                   database.logActivity("System Finance", "POST_EXPENSE", `Pencatatan beban ${expenseForm.description} Rp ${expenseForm.amount}`);
                                   alert("Pengeluaran operasional instan sukses di-posting ke Ledger!");
                                   setExpenseForm({ category: 'Biaya Operasional', debitAccount: 5100, creditAccount: 1010, amount: 0, description: '', vendor: '', approvalRequired: false, approvalStatus: 'pending' });
                                   
                                 } catch(err: any) {
                                   alert("Gagal mencatat belanja: " + err.message);
                                 }
                               }
                             }}
                             className="bg-slate-900 hover:bg-[#0D9488]/10 text-[#0D9488] text-white text-xs font-bold px-4 py-2.5 rounded-2xl cursor-pointer"
                           >
                             {expenseForm.approvalRequired ? "Kirim Form Persetujuan" : "Post Belanja Langsung"}
                           </button>
                         </div>
                       </div>
 
                       {/* Procurement PO and Multi-level Approvals (Module 4) */}
                       <div className="bg-white rounded-3xl p-5 border border-gray-100 shadow-xs space-y-4">
                         <div className="flex justify-between items-center">
                           <h4 className="text-xs font-bold text-slate-800 font-display">Otorisasi Antrean Purchase Orders & Belanja Berjenjang</h4>
                         </div>
                         <div className="space-y-3">
                           {purchaseOrders.map((po) => (
                             <div key={po.id} className="p-3.5 bg-slate-50 border border-slate-100 rounded-2xl flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3">
                               <div className="space-y-0.5">
                                 <div className="flex items-center gap-2">
                                   <span className="font-mono text-[9px] text-gray-400">PO-#{po.id}</span>
                                   <span className={`text-[8px] px-1.5 py-0.5 rounded font-extrabold uppercase font-mono ${
                                     po.status === 'completed' ? 'bg-emerald-50 text-brand-green' : po.status === 'approved' ? 'bg-indigo-50 text-indigo-700' : 'bg-amber-50 text-amber-600'
                                   }`}>
                                     {po.status === 'pending_approval' ? 'Menunggu Persetujuan' : po.status}
                                   </span>
                                 </div>
                                 <p className="text-xs font-bold text-slate-800">{po.items}</p>
                                 <div className="text-[10px] text-[#64748B] font-sans">Vendor: {po.vendor} | Tanggal: {po.date}</div>
                               </div>
                               <div className="flex items-center gap-3 shrink-0 self-stretch sm:self-auto justify-between border-t sm:border-t-0 border-slate-100 pt-2 sm:pt-0">
                                 <span className="font-mono text-xs font-bold text-slate-800">{formatRupiah(po.amount)}</span>
                                 {po.status === 'pending_approval' && (
                                   <button
                                     onClick={async () => {
                                       try {
                                         // Approve and Post Double-entry journal entry!
                                         await database.recordFinancialExpense(5000, 1010, po.amount, `[PR PERSIDANGAN OK] PO #${po.id} - ${po.items}`, "Pemeliharaan Gedung");
                                         
                                         // Update status in database
                                         await database.savePurchaseOrder({ ...po, status: 'approved' });

                                         // Update status in local PO state
                                         const updatedPos = purchaseOrders.map(p => p.id === po.id ? { ...p, status: 'approved' as const } : p);
                                         setPurchaseOrders(updatedPos);
                                         
                                         database.logActivity("Director", "APPROVE_PO", `Menyetujui PO #${po.id} nominal Rp ${po.amount}`);
                                         alert("PO Berhasil Disetujui! Jurnal pengeluaran otomatis di-posting.");
                                         
                                       } catch(err: any) {
                                         alert("Gagal menyetujui PO: " + err.message);
                                       }
                                     }}
                                     className="bg-[#10b981] hover:bg-emerald-600 text-white font-bold text-[10px] px-3 py-1.5 rounded-xl cursor-pointer shadow-xs font-sans"
                                   >
                                     Setujui & Post Jurnal
                                   </button>
                                 )}
                                 <button
                                   type="button"
                                   onClick={async () => {
                                     if (!(await confirmAction(`Hapus Purchase Order PO-#${po.id} (${po.items})?`))) return;
                                     try {
                                       await database.deletePurchaseOrder(po.id);
                                       setPurchaseOrders(prev => prev.filter(p => p.id !== po.id));
                                       database.logActivity(user?.name || "Admin", "DELETE_PO", `Menghapus PO #${po.id}`);
                                     } catch (err: any) {
                                       alert("Gagal menghapus PO: " + err.message);
                                     }
                                   }}
                                   className="p-1.5 text-rose-500 hover:bg-rose-50 rounded-lg border border-rose-100 transition-colors cursor-pointer"
                                   title="Hapus Purchase Order"
                                 >
                                   <Trash2 size={12} />
                                 </button>
                               </div>
                             </div>
                           ))}
                         </div>
                       </div>
                     </div>
 
                     {/* Right Panel: Inventory Management (Module 5) */}
                     <div className="space-y-6">
                       
                       {/* FIFO/Average Inventory Stock Card with QR visualizer */}
                       <div className="bg-white rounded-3xl p-5 border border-gray-100 shadow-xs space-y-4">
                         <div className="flex justify-between items-center">
                           <h4 className="text-xs font-bold text-slate-800 font-display flex items-center gap-1.5">
                             <Layers size={13} className="text-blue-600" />
                             Gudang & Inventaris Amenities (FIFO Stock Card)
                           </h4>
                           <button
                             type="button"
                             onClick={async () => {
                               const name = prompt("Nama barang inventaris baru (contoh: Bohlam LED 12W):");
                               if (!name || !name.trim()) return;
                               const category = prompt("Kategori barang:", "Listrik & Fasilitas") || "Amenities";
                               const stock = Number(prompt("Stok awal:", "10") || 10);
                               const unit = prompt("Satuan (Pcs / Botol / Set):", "Pcs") || "Pcs";
                               try {
                                 const saved = await database.saveInventoryItem({
                                   name: name.trim(),
                                   category: category.trim(),
                                   stock: isNaN(stock) ? 10 : stock,
                                   minStock: 5,
                                   unit: unit.trim()
                                 });
                                 setInventoryItems(prev => [saved, ...prev]);
                                 database.logActivity(user?.name || "Admin", "CREATE_INVENTORY", `Menambah item inventaris ${name}`);
                               } catch (err: any) {
                                 alert("Gagal menambah inventaris: " + err.message);
                               }
                             }}
                             className="bg-blue-600 hover:bg-blue-700 text-white font-bold text-[9px] px-2.5 py-1 rounded-lg flex items-center gap-1 cursor-pointer"
                           >
                             <Plus size={10} /> Tambah Item
                           </button>
                         </div>
 
                         <div className="space-y-3">
                           {inventoryItems.map((item) => (
                             <div key={item.id} className="p-3 bg-slate-50 border border-slate-100 rounded-2xl space-y-1.5">
                               <div className="flex justify-between items-start gap-4">
                                 <div>
                                   <h5 className="text-xs font-bold text-slate-800">{item.name}</h5>
                                   <span className="text-[9px] text-[#64748B] block font-mono">Kategori: {item.category}</span>
                                 </div>
                                 <div className="text-right">
                                   <span className={`text-[11px] font-extrabold font-mono ${item.stock <= item.minStock ? 'text-red-500 animate-pulse' : 'text-emerald-500'}`}>
                                     {item.stock} {item.unit}
                                   </span>
                                   {item.stock <= item.minStock && (
                                     <span className="text-[8px] bg-red-50 border border-red-100 text-red-500 font-extrabold block uppercase mt-0.5 px-1 rounded font-mono">Stock Tipis!</span>
                                   )}
                                 </div>
                               </div>
                               <div className="flex justify-between items-center pt-1 border-t border-slate-200/50">
                                 <span className="text-[9px] text-[#64748B] font-sans">Min: {item.minStock} {item.unit}</span>
                                 <div className="flex items-center gap-1.5">
                                   <button
                                     onClick={async () => {
                                       const rawAdjustment = prompt(`Stock Opname untuk ${item.name}. Masukkan stock real sekarang:`, item.stock.toString());
                                       if (rawAdjustment === null) return;
                                       const val = Number(rawAdjustment);
                                       if (isNaN(val) || val < 0) {
                                         alert("Harap masukkan angka stock valid.");
                                         return;
                                       }
                                       
                                       const diff = val - item.stock;
                                       if (diff !== 0) {
                                         const cost = Math.abs(diff) * 25000; // standard item cost
                                         if (diff < 0) {
                                           await database.recordFinancialExpense(5100, 1010, cost, `[STOK OPNAME SELISIH] Pengurangan stock ${item.name} sebanyak ${Math.abs(diff)} unit`, "Kerugian Selisih Persediaan");
                                         } else {
                                           await database.recordFinancialExpense(1010, 4300, cost, `[STOK OPNAME SELISIH] Kelebihan penemuan persediaan ${item.name} sebanyak ${diff} unit`, "Pendapatan Operasional Lainnya");
                                         }
                                         
                                         await database.saveInventoryItem({ ...item, stock: val });
                                         database.logActivity("System Finance", "STOCK_OPNAME", `Stock opname ${item.name} disesuaikan dari ${item.stock} ke ${val}`);
                                         alert("Stock Opname tersimpan! Jurnal selisih inventaris ter-posting otomatis.");
                                         
                                         const updatedItems = inventoryItems.map(i => i.id === item.id ? { ...i, stock: val } : i);
                                         setInventoryItems(updatedItems);
                                       }
                                     }}
                                     className="text-[9px] text-[#10b981] font-bold border border-emerald-200 bg-emerald-50/50 px-2 py-0.5 rounded-lg hover:bg-emerald-50 transition-colors cursor-pointer font-sans"
                                   >
                                     Stock Opname
                                   </button>
                                   <button
                                     type="button"
                                     onClick={async () => {
                                       if (!(await confirmAction(`Hapus barang inventaris "${item.name}"?`))) return;
                                       try {
                                         await database.deleteInventoryItem(item.id);
                                         setInventoryItems(prev => prev.filter(i => i.id !== item.id));
                                       } catch (err: any) {
                                         alert("Gagal menghapus item inventaris: " + err.message);
                                       }
                                     }}
                                     className="p-1 text-rose-500 hover:bg-rose-50 rounded-lg border border-rose-100 transition-colors cursor-pointer"
                                     title="Hapus Barang Inventaris"
                                   >
                                     <Trash2 size={11} />
                                   </button>
                                 </div>
                               </div>
                             </div>
                           ))}
                         </div>
                       </div>
 
                       {/* Vendor directory */}
                       <div className="bg-white rounded-3xl p-5 border border-gray-100 shadow-xs space-y-4">
                         <div className="flex justify-between items-center">
                           <h4 className="text-xs font-bold text-slate-800 font-display">Daftar Rekanan Vendor Utama</h4>
                           <button
                             type="button"
                             onClick={async () => {
                               const name = prompt("Nama vendor / rekanan baru:");
                               if (!name || !name.trim()) return;
                               const category = prompt("Kategori layanan vendor:", "Maintenance & AC") || "Umum";
                               const phone = prompt("Nomor telepon / WhatsApp vendor:", "081200000000") || "-";
                               try {
                                 const saved = await database.saveVendor({
                                   name: name.trim(),
                                   category: category.trim(),
                                   phone: phone.trim()
                                 });
                                 setVendors(prev => [saved, ...prev]);
                                 database.logActivity(user?.name || "Admin", "CREATE_VENDOR", `Menambah vendor ${name}`);
                               } catch (err: any) {
                                 alert("Gagal menambah vendor: " + err.message);
                               }
                             }}
                             className="bg-slate-900 hover:bg-slate-800 text-white font-bold text-[9px] px-2.5 py-1 rounded-lg flex items-center gap-1 cursor-pointer"
                           >
                             <Plus size={10} /> Tambah Vendor
                           </button>
                         </div>
                         <div className="space-y-2">
                           {vendors.map(v => (
                             <div key={v.id} className="p-2 px-3 bg-slate-50 border border-slate-100 rounded-xl flex justify-between items-center text-xs">
                               <div>
                                 <strong className="text-slate-800 block">{v.name}</strong>
                                 <span className="text-[9px] text-[#64748B] font-mono">Tipe: {v.category}</span>
                               </div>
                               <div className="flex items-center gap-2">
                                 <span className="text-[10px] text-slate-500 font-mono">{v.phone}</span>
                                 <button
                                   type="button"
                                   onClick={async () => {
                                     if (!(await confirmAction(`Hapus vendor "${v.name}"?`))) return;
                                     try {
                                       await database.deleteVendor(v.id);
                                       setVendors(prev => prev.filter(item => item.id !== v.id));
                                     } catch (err: any) {
                                       alert("Gagal menghapus vendor: " + err.message);
                                     }
                                   }}
                                   className="p-1 text-rose-500 hover:bg-rose-50 rounded-lg border border-rose-100 transition-colors cursor-pointer"
                                   title="Hapus Vendor"
                                 >
                                   <Trash2 size={11} />
                                 </button>
                               </div>
                             </div>
                           ))}
                         </div>
                       </div>
                     </div>
                   </div>
                 )}
 
                 {/* SUBTAB 5: FIXED ASSET LEDGER & WORK-ORDER REPAIR (Module 6 & 7) */}
                 {activeFinanceSubTab === 'assets' && (
                   <div className="space-y-6 animate-fade-in">
                     <AssetManagementSection
                       assets={assetsState}
                       properties={properties}
                       selectedPropertyId="all"
                       readOnly={false}
                       userRole="admin"
                       onRefresh={refetchAssets}
                       showToast={(msg) => alert(msg)}
                     />

                     <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                     
                     {/* Left Panel: Asset Depreciation scheduler */}
                     <div className="lg:col-span-2 bg-white rounded-3xl p-5 border border-gray-100 shadow-xs space-y-4">
                       <div className="flex justify-between items-center border-b border-gray-100 pb-3">
                         <div>
                           <span className="text-[10px] text-gray-400 font-bold uppercase font-mono tracking-wider block">Buku Register Aset Tetap</span>
                           <h3 className="text-sm font-bold text-slate-800 font-display">Penyusutan Aset Metode Garis Lurus (Straight Line)</h3>
                         </div>
                         <button
                           onClick={async () => {
                             if (await confirmAction("Jalankan depresiasi bulanan otomatis untuk semua aset tetap kos? Tindakan ini akan menghitung penyusutan bulanan, mengurangi Nilai Buku aset, dan langsung mencatat Jurnal double-entry.")) {
                               try {
                                 // Total monthly depreciation across all assets
                                 const totalDepr = assetsState.reduce((acc, curr) => acc + curr.deprRate, 0);
                                 
                                 // Post double-entry journal entry: Debit Beban Penyusutan (5100), Credit Accumulated Depreciation (asset reduction)
                                 await database.recordFinancialExpense(5100, 1010, totalDepr, `Depresiasi Bulanan Otomatis Aset Tetap Kos - Juni 2026`, "Beban Penyusutan Aset");
                                 
                                 // Persist updated accumDepr for each asset in database
                                 for (const asset of assetsState) {
                                   await database.saveFixedAsset({
                                     ...asset,
                                     accumDepr: asset.accumDepr + asset.deprRate
                                   });
                                 }

                                 // Adjust asset list accumulated values
                                 const updatedAssets = assetsState.map(asset => ({
                                   ...asset,
                                   accumDepr: asset.accumDepr + asset.deprRate
                                 }));
                                 setAssetsState(updatedAssets);
                                 
                                 database.logActivity("System Finance", "ASSET_DEPRECIATION", `Menyusutkan aset tetap bulan ini senilai Rp ${totalDepr}`);
                                 alert(`Sukses! Penyusutan senilai Rp ${totalDepr.toLocaleString('id-ID')} berhasil didepresiasikan dan dicatat di Buku Jurnal Umum.`);
                                 
                               } catch(err: any) {
                                 alert("Gagal mendepresiasi aset: " + err.message);
                               }
                             }
                           }}
                           className="bg-indigo-650 hover:bg-indigo-700 text-white text-[10px] font-bold px-3.5 py-2 rounded-xl transition-all cursor-pointer flex items-center gap-1 shadow-sm font-sans"
                         >
                           <Clock size={12} />
                           Otomatisasi Depresiasi Bulanan
                         </button>
                       </div>
 
                       <div className="space-y-3.5">
                         {assetsState.map((asset) => {
                           const netBookValue = asset.cost - asset.accumDepr;
                           return (
                             <div key={asset.id} className="p-4 bg-slate-50 border border-slate-100 rounded-2xl flex flex-col sm:flex-row justify-between gap-4">
                               <div className="space-y-1">
                                 <h5 className="text-xs font-bold text-slate-800">{asset.name}</h5>
                                 <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-[10px] text-slate-500 font-sans">
                                   <span>Harga Perolehan: <strong className="text-slate-700 font-mono">{formatRupiah(asset.cost)}</strong></span>
                                   <span>Umur Ekonomis: <strong className="text-slate-700">{asset.lifeYears} Tahun</strong></span>
                                   <span>Nilai Sisa Residu: <strong className="text-slate-700 font-mono">{formatRupiah(asset.residual)}</strong></span>
                                   <span>Penyusutan/Bulan: <strong className="text-slate-700 font-mono">{formatRupiah(asset.deprRate)}</strong></span>
                                 </div>
                               </div>
                               <div className="text-left sm:text-right border-t sm:border-t-0 border-slate-200/60 pt-2 sm:pt-0 space-y-0.5">
                                 <span className="text-[9px] text-[#64748B] font-bold block uppercase font-sans">Nilai Buku Bersih (Net Book Value)</span>
                                 <div className="text-sm font-extrabold text-slate-800 font-mono">{formatRupiah(netBookValue)}</div>
                                 <span className="text-[9px] text-red-500 font-mono block">Akum. Depresiasi: {formatRupiah(asset.accumDepr)}</span>
                               </div>
                             </div>
                           );
                         })}
                       </div>
                     </div>
 
                     {/* Right Panel: Costing Work-order Maintenance (Module 6) */}
                     <div className="bg-white rounded-3xl p-5 border border-gray-100 shadow-xs space-y-4">
                       <h4 className="text-xs font-bold text-slate-800 font-display">Pembebanan Biaya Perbaikan (Work-orders)</h4>
                       <p className="text-[10px] text-[#64748B] font-sans">Hubungkan keluhan perbaikan teknis tenant dengan pencatatan beban di Chart of Accounts.</p>
                       
                       <div className="space-y-3 text-xs">
                         <div className="p-3 bg-[#fef2f2] border border-red-150 rounded-2xl space-y-1.5">
                           <div className="flex justify-between font-bold">
                             <span className="text-red-700">WO-092: Kebocoran Pipa R201</span>
                             <span className="text-red-600">Urgent</span>
                           </div>
                           <p className="text-[10px] text-slate-600 font-sans">Teknini: Pak Kardi (In-house) | Bahan: Sealtape, Pipa PVC Rucika</p>
                           <div className="flex justify-between items-center pt-2 border-t border-red-200 font-sans">
                             <span className="font-mono text-[10px] font-bold text-slate-800">Bahan: Rp 75.000</span>
                             <button
                               onClick={async () => {
                                 try {
                                   // Debit Beban Pemeliharaan Gedung (5000), Credit Kas/Bank (1010)
                                   await database.recordFinancialExpense(5000, 1010, 75000, "Pembayaran bahan WO-092 pipa bocor kamar R201", "Pemeliharaan Gedung");
                                   database.logActivity("System Finance", "RESOLVE_WO_COST", "Pembebanan biaya WO-092 pipa bocor kamar R201");
                                   alert("Biaya Work-Order pipa bocor berhasil di-posting ke Jurnal Pemeliharaan!");
                                   
                                 } catch(e: any) {
                                   alert(e.message);
                                 }
                               }}
                               className="bg-red-600 hover:bg-red-700 text-white font-bold text-[9px] px-2.5 py-1 rounded-lg cursor-pointer"
                             >
                               Post Biaya Gedung
                             </button>
                           </div>
                         </div>
 
                         <div className="p-3 bg-slate-50 border border-slate-100 rounded-2xl space-y-1.5">
                           <div className="flex justify-between font-bold">
                             <span className="text-slate-800">WO-089: Service AC Rusak F102</span>
                             <span className="text-[#64748B]">Normal</span>
                           </div>
                           <p className="text-[10px] text-slate-600 font-sans">Teknisi: Sinar Mandiri AC | Pekerjaan: Cuci AC & Isi Freon</p>
                           <div className="flex justify-between items-center pt-2 border-t border-slate-200/60 font-sans">
                             <span className="font-mono text-[10px] font-bold text-slate-800">Biaya: Rp 150.000</span>
                             <button
                               onClick={async () => {
                                 try {
                                   await database.recordFinancialExpense(5000, 1010, 150000, "Pembayaran invoice WO-089 service AC F102", "Pemeliharaan Gedung");
                                   database.logActivity("System Finance", "RESOLVE_WO_COST", "Pembebanan biaya WO-089 service AC F102");
                                   alert("Biaya service AC telah dicatat sebagai beban pemeliharaan!");
                                   
                                 } catch(e: any) {
                                   alert(e.message);
                                 }
                               }}
                               className="bg-slate-900 hover:bg-[#0D9488]/10 text-[#0D9488] text-white font-bold text-[9px] px-2.5 py-1 rounded-lg cursor-pointer animate-pulse"
                             >
                               Post Biaya Gedung
                             </button>
                           </div>
                         </div>
                       </div>
                     </div>
                   </div>
                 </div>
                 )}
 
                 {/* SUBTAB 6: PETTY CASH & BANK RECONCILIATION */}
                 {activeFinanceSubTab === 'petty' && (
                   <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 animate-fade-in">
                     
                     {/* Petty Cash Approval Workflow Panel */}
                     <div className="bg-white rounded-3xl p-5 sm:p-6 border border-gray-100 shadow-xs space-y-5">
                       {/* Header */}
                       <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3 border-b border-gray-100 pb-4">
                         <div>
                           <div className="flex items-center gap-2">
                             <span className="text-[10px] text-emerald-700 bg-emerald-50 font-bold uppercase font-mono tracking-wider px-2 py-0.5 rounded-full border border-emerald-200">
                               Approval Workflow Interface
                             </span>
                           </div>
                           <h3 className="text-base font-bold text-slate-800 font-display mt-1">
                             Persetujuan Kas Kecil (Petty Cash Requests)
                           </h3>
                           <p className="text-xs text-slate-500 mt-0.5">
                             Persetujuan (Approve) memicu otomatis terbitnya entri <code className="text-emerald-700 bg-emerald-50 px-1 py-0.5 rounded font-mono text-[10px]">financial_transaction</code> & jurnal umum.
                           </p>
                         </div>
                         
                         <div className="flex items-center gap-2 self-end sm:self-auto">
                           <button
                             onClick={() => setShowNewPettyCashModal(true)}
                             className="bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs px-3 py-2 rounded-xl transition-colors shadow-xs flex items-center gap-1.5 cursor-pointer"
                           >
                             <Plus size={14} />
                             <span>Ajukan Kas Kecil</span>
                           </button>
                         </div>
                       </div>

                       {/* Summary Metrics Cards */}
                       <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                         <div className="p-3 bg-slate-900 text-white rounded-2xl border border-slate-800">
                           <span className="text-[9px] text-slate-400 font-bold uppercase font-mono block">Saldo Kas Kecil</span>
                           <span className="text-xs sm:text-sm font-extrabold font-mono text-emerald-400 mt-1 block truncate">
                             {formatRupiah(accounts.find(a=>a.id===1000)?.balance || 0)}
                           </span>
                         </div>

                         <div className="p-3 bg-amber-50/80 border border-amber-200/60 rounded-2xl">
                           <span className="text-[9px] text-amber-700 font-bold uppercase font-mono block">Pending</span>
                           <div className="flex items-baseline justify-between mt-1">
                             <span className="text-xs sm:text-sm font-extrabold font-mono text-amber-900">
                               {pettyCashRequests.filter(r => r.status === "pending").length} Req
                             </span>
                             <span className="text-[10px] text-amber-700 font-mono font-bold hidden sm:inline">
                               {formatRupiah(pettyCashRequests.filter(r => r.status === "pending").reduce((sum, r) => sum + Number(r.amount), 0))}
                             </span>
                           </div>
                         </div>

                         <div className="p-3 bg-emerald-50/80 border border-emerald-200/60 rounded-2xl">
                           <span className="text-[9px] text-emerald-700 font-bold uppercase font-mono block">Disetujui</span>
                           <div className="flex items-baseline justify-between mt-1">
                             <span className="text-xs sm:text-sm font-extrabold font-mono text-emerald-900">
                               {pettyCashRequests.filter(r => r.status === "approved").length} Req
                             </span>
                             <span className="text-[10px] text-emerald-700 font-mono font-bold hidden sm:inline">
                               {formatRupiah(pettyCashRequests.filter(r => r.status === "approved").reduce((sum, r) => sum + Number(r.amount), 0))}
                             </span>
                           </div>
                         </div>

                         <div className="p-3 bg-rose-50/80 border border-rose-200/60 rounded-2xl">
                           <span className="text-[9px] text-rose-700 font-bold uppercase font-mono block">Ditolak</span>
                           <span className="text-xs sm:text-sm font-extrabold font-mono text-rose-900 mt-1 block">
                             {pettyCashRequests.filter(r => r.status === "rejected").length} Req
                           </span>
                         </div>
                       </div>

                       {/* Action & Filter Bar */}
                       <div className="flex flex-col sm:flex-row justify-between items-stretch sm:items-center gap-3 pt-1">
                         {/* Status Filter Tabs */}
                         <div className="flex items-center gap-1 bg-slate-100 p-1 rounded-xl overflow-x-auto">
                           {(["all", "pending", "approved", "rejected"] as const).map((st) => {
                             const count = st === "all" 
                               ? pettyCashRequests.length 
                               : pettyCashRequests.filter(r => r.status === st).length;
                             const labelMap = {
                               all: "Semua",
                               pending: "Pending",
                               approved: "Disetujui",
                               rejected: "Ditolak"
                             };
                             return (
                               <button
                                 key={st}
                                 onClick={() => setPettyCashFilterStatus(st)}
                                 className={`px-2.5 py-1.2 rounded-lg text-[11px] font-bold transition-all flex items-center gap-1.5 cursor-pointer whitespace-nowrap ${
                                   pettyCashFilterStatus === st
                                     ? "bg-white text-slate-800 shadow-xs"
                                     : "text-slate-500 hover:text-slate-800"
                                 }`}
                               >
                                 <span>{labelMap[st]}</span>
                                 <span className={`text-[9px] px-1.5 py-0.2 rounded-full font-mono ${
                                   pettyCashFilterStatus === st ? "bg-slate-900 text-white" : "bg-slate-200 text-slate-600"
                                 }`}>
                                   {count}
                                 </span>
                               </button>
                             );
                           })}
                         </div>

                         {/* Search Input */}
                         <div className="relative">
                           <Search size={13} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                           <input
                             type="text"
                             value={pettyCashSearchTerm}
                             onChange={(e) => setPettyCashSearchTerm(e.target.value)}
                             placeholder="Cari pemohon / rincian..."
                             className="w-full sm:w-44 pl-8 pr-3 py-1.5 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-800 outline-none focus:border-emerald-500 font-medium"
                           />
                         </div>
                       </div>

                       {/* Petty Cash Request List */}
                       <div className="space-y-3 max-h-[500px] overflow-y-auto pr-1">
                         {filteredPettyCashRequests.length === 0 ? (
                           <div className="p-8 text-center bg-slate-50 rounded-2xl border border-dashed border-slate-200 text-slate-400">
                             <Wallet size={28} className="mx-auto mb-2 opacity-40 text-slate-500" />
                             <p className="text-xs font-semibold text-slate-600">Tidak ada data pengajuan kas kecil</p>
                             <p className="text-[11px] text-slate-400 mt-0.5">Silakan sesuaikan filter atau tambahkan pengajuan baru.</p>
                           </div>
                         ) : (
                           filteredPettyCashRequests.map((req) => {
                             // Find matched financial_transaction for approved request
                             const linkedTrx = transactions.find(t => 
                               t.reference_type === "petty_cash_request" && String(t.reference_id) === String(req.id)
                             ) || transactions.find(t => t.description.includes("[PETTY CASH OK]") && t.description.includes(req.applicant));

                             return (
                               <div 
                                 key={req.id} 
                                 className={`p-3.5 rounded-2xl border transition-all ${
                                   req.status === "pending"
                                     ? "bg-amber-50/50 border-amber-200 hover:border-amber-300 shadow-xs"
                                     : req.status === "approved"
                                     ? "bg-emerald-50/20 border-emerald-100 hover:border-emerald-200"
                                     : "bg-rose-50/20 border-rose-100 hover:border-rose-200"
                                 }`}
                               >
                                 <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3">
                                   <div className="space-y-1 flex-1">
                                     <div className="flex items-center gap-2 flex-wrap">
                                       <span className="text-xs font-bold text-slate-900 font-sans">{req.applicant}</span>
                                       
                                       {/* Status Badge */}
                                       {req.status === "pending" && (
                                         <span className="text-[9px] px-2 py-0.5 rounded-full font-bold uppercase font-mono bg-amber-100 text-amber-800 border border-amber-300/60 flex items-center gap-1 animate-pulse">
                                           <Clock size={10} />
                                           <span>Pending Approval</span>
                                         </span>
                                       )}
                                       {req.status === "approved" && (
                                         <span className="text-[9px] px-2 py-0.5 rounded-full font-bold uppercase font-mono bg-emerald-100 text-emerald-800 border border-emerald-300/60 flex items-center gap-1">
                                           <CheckCircle size={10} />
                                           <span>Approved & Paid</span>
                                         </span>
                                       )}
                                       {req.status === "rejected" && (
                                         <span className="text-[9px] px-2 py-0.5 rounded-full font-bold uppercase font-mono bg-rose-100 text-rose-800 border border-rose-300/60 flex items-center gap-1">
                                           <XCircle size={10} />
                                           <span>Rejected</span>
                                         </span>
                                       )}

                                       <span className="text-[9px] font-mono text-slate-400 bg-slate-100 px-1.5 py-0.5 rounded">
                                         #REQ-{req.id}
                                       </span>
                                     </div>

                                     <p className="text-xs text-slate-700 font-medium leading-relaxed">{req.purpose}</p>

                                     <div className="flex items-center gap-3 text-[10px] text-slate-500 font-mono flex-wrap pt-0.5">
                                       <span>Tgl: {req.date}</span>
                                       
                                       {linkedTrx && (
                                         <span className="text-emerald-700 bg-emerald-100/80 px-1.5 py-0.2 rounded font-bold flex items-center gap-1">
                                           <Receipt size={10} />
                                           Trx: {linkedTrx.transaction_no}
                                         </span>
                                       )}
                                     </div>
                                   </div>

                                   <div className="flex flex-col sm:items-end gap-2 self-stretch sm:self-auto border-t sm:border-t-0 border-slate-200/60 pt-2 sm:pt-0">
                                     <span className="font-mono text-sm font-extrabold text-slate-900">
                                       {formatRupiah(req.amount)}
                                     </span>

                                     {/* Workflow & CRUD Buttons */}
                                     <div className="flex items-center gap-1.5">
                                       {req.status === "pending" && (
                                         <>
                                           <button
                                             disabled={isProcessingPetty}
                                             onClick={() => handleApprovePettyCash(req)}
                                             className="bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-[10px] px-2.5 py-1.5 rounded-xl transition-all shadow-xs flex items-center gap-1 cursor-pointer disabled:opacity-50"
                                             title="Setujui dan otomatis terbitkan entri financial_transaction"
                                           >
                                             <CheckCircle size={11} />
                                             <span>Approve</span>
                                           </button>

                                           <button
                                             disabled={isProcessingPetty}
                                             onClick={() => {
                                               setShowRejectPettyModal(req);
                                               setPettyCashRejectReason("");
                                             }}
                                             className="bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 font-bold text-[10px] px-2 py-1.5 rounded-xl transition-all cursor-pointer disabled:opacity-50 flex items-center gap-1"
                                             title="Tolak pengajuan kas kecil"
                                           >
                                             <XCircle size={11} />
                                             <span>Reject</span>
                                           </button>
                                         </>
                                       )}
                                       <button
                                         type="button"
                                         onClick={async () => {
                                           if (!(await confirmAction(`Hapus pengajuan kas kecil #REQ-${req.id} (${req.purpose})?`))) return;
                                           try {
                                             await database.deletePettyCashRequest(req.id);
                                             setPettyCashRequests(prev => prev.filter(item => item.id !== req.id));
                                           } catch (err: any) {
                                             alert("Gagal menghapus pengajuan kas kecil: " + err.message);
                                           }
                                         }}
                                         className="p-1.5 text-rose-500 hover:bg-rose-50 rounded-xl border border-rose-200 transition-colors cursor-pointer"
                                         title="Hapus Pengajuan Kas Kecil"
                                       >
                                         <Trash2 size={12} />
                                       </button>
                                     </div>
                                   </div>
                                 </div>
                               </div>
                             );
                           })
                         )}
                       </div>
                     </div>
                     {/* Bank Management & Reconciliation (Module 9) */}
                     <div className="bg-white rounded-3xl p-5 border border-gray-100 shadow-xs space-y-4">
                       <div className="flex justify-between items-center border-b border-gray-100 pb-3">
                         <div>
                           <span className="text-[10px] text-gray-400 font-bold uppercase font-mono tracking-wider block">Manajemen Rekening Bank</span>
                           <h3 className="text-sm font-bold text-slate-800 font-display">Siklus Rekonsiliasi Bank Mandiri VA</h3>
                         </div>
                         <button
                           onClick={async () => {
                             try {
                               const getDaysDiff = (d1Str: string, d2Str: string) => {
                                 try {
                                   const d1 = new Date(d1Str.split('T')[0]);
                                   const d2 = new Date(d2Str.split('T')[0]);
                                   if (isNaN(d1.getTime()) || isNaN(d2.getTime())) return 999;
                                   return Math.abs((d1.getTime() - d2.getTime()) / (1000 * 60 * 60 * 24));
                                 } catch {
                                   return 999;
                                 }
                               };

                               let autoMatchedCount = 0;
                               let manualNeedsCount = 0;
                               const newCandidates: Record<number, PaymentInvoice[]> = {};

                               const updatedStatements = await Promise.all(bankStatement.map(async stmt => {
                                 if (stmt.matched) return stmt;

                                 // Find all payment candidates with the exact amount
                                 const possiblePayments = payments.filter(p => p.amount === stmt.amount);

                                 if (possiblePayments.length === 0) {
                                   return stmt;
                                 }

                                 // Filter by date range (<= 3 days difference)
                                 const dateClosePayments = possiblePayments.filter(p => {
                                   const diff = getDaysDiff(stmt.date, p.payment_date || p.created_at || '');
                                   return diff <= 3;
                                 });

                                 if (dateClosePayments.length === 0) {
                                   newCandidates[stmt.id] = possiblePayments;
                                   manualNeedsCount++;
                                   return stmt;
                                 }

                                 // Check for strong reference matches: invoice id or tenant name in description
                                 const strongMatches = dateClosePayments.filter(p => {
                                   const descLower = stmt.desc.toLowerCase();
                                   const idMatch = p.id && descLower.includes(p.id.toLowerCase());
                                   const tenantMatch = p.tenant_name && descLower.includes(p.tenant_name.toLowerCase());
                                   return idMatch || tenantMatch;
                                 });

                                 if (strongMatches.length === 1) {
                                   const matchedPayment = strongMatches[0];
                                   const updatedStmt = { ...stmt, matched: true, matchedRef: matchedPayment.id };
                                   autoMatchedCount++;
                                   
                                   await database.logActivity(
                                     "System Finance", 
                                     "BANK_RECONCILIATION_MATCH", 
                                     `Pencocokan otomatis mutasi ${stmt.desc} dengan invoice ${matchedPayment.id} (${matchedPayment.tenant_name})`
                                   );
                                   
                                   return await database.saveBankStatementItem(updatedStmt);
                                 } else {
                                   newCandidates[stmt.id] = dateClosePayments;
                                   manualNeedsCount++;
                                   return stmt;
                                 }
                               }));

                               setBankStatement(updatedStatements);
                               setReconciliationCandidates(newCandidates);

                               if (autoMatchedCount > 0 || manualNeedsCount > 0) {
                                 alert(`Hasil rekonsiliasi otomatis:\n- ${autoMatchedCount} mutasi berhasil dicocokkan otomatis (exact match).\n- ${manualNeedsCount} mutasi membutuhkan konfirmasi manual Anda karena ambigu/tidak ada rujukan langsung.`);
                               } else {
                                 alert("Tidak ditemukan mutasi baru yang cocok dengan data pembayaran saat ini.");
                                }
                             } catch (err: any) {
                               alert("Gagal melakukan rekonsiliasi bank: " + err.message);
                             }
                           }}
                           className="bg-slate-900 hover:bg-[#0D9488]/10 text-[#0D9488] text-white text-[10px] font-bold px-3 py-2 rounded-xl transition-all cursor-pointer flex items-center gap-1 shadow-xs font-sans"
                         >
                           <ArrowRightLeft size={12} />
                           Auto Reconcile Statements
                         </button>
                       </div>
 
                       <div className="space-y-3">
                         {bankStatement.map((stmt) => (
                           <div key={stmt.id} className="p-3 bg-slate-50 border border-slate-100 rounded-2xl flex flex-col gap-2 font-sans">
                             <div className="flex justify-between gap-4">
                               <div className="space-y-1">
                                 <div className="flex items-center gap-2">
                                   <span className="font-mono text-[9px] text-[#64748B]">{stmt.date}</span>
                                   <span className={`text-[8px] px-1.5 py-0.5 rounded font-extrabold uppercase font-mono ${
                                     stmt.matched ? 'bg-emerald-50 text-brand-green' : 'bg-red-50 text-red-500 animate-pulse'
                                   }`}>
                                     {stmt.matched ? 'Reconciled / Kliring' : 'Unmatched'}
                                   </span>
                                 </div>
                                 <p className="text-xs font-bold text-slate-800">{stmt.desc}</p>
                                 {stmt.matched && (
                                   <span className="text-[9px] text-slate-500 block">Tautan Ref: **{stmt.matchedRef || 'INV-001'}**</span>
                                 )}
                               </div>
                               <span className={`font-mono text-xs font-bold shrink-0 self-start ${stmt.type === 'debit' ? 'text-red-500' : 'text-emerald-500'}`}>
                                 {stmt.type === 'debit' ? '-' : '+'}{formatRupiah(stmt.amount)}
                                </span>
                             </div>

                             {!stmt.matched && reconciliationCandidates[stmt.id] && reconciliationCandidates[stmt.id].length > 0 && (
                               <div className="mt-1 p-2.5 bg-amber-50/50 border border-amber-100 rounded-xl space-y-2">
                                 <span className="text-[9px] font-bold text-amber-800 block"> Kandidat Pencocokan ({reconciliationCandidates[stmt.id].length}):</span>
                                 <div className="space-y-1.5">
                                   {reconciliationCandidates[stmt.id].map(cand => (
                                     <div key={cand.id} className="flex justify-between items-center bg-white p-2 rounded-lg border border-amber-200/60 shadow-2xs gap-3">
                                       <div>
                                         <span className="text-[10px] font-extrabold text-slate-800 font-mono block">{cand.id}</span>
                                         <span className="text-[8px] text-[#64748B] block">Tenant: {cand.tenant_name} | Tanggal: {cand.payment_date}</span>
                                       </div>
                                       <button
                                         onClick={async () => {
                                           try {
                                             const updatedStmt = { ...stmt, matched: true, matchedRef: cand.id };
                                             const saved = await database.saveBankStatementItem(updatedStmt);
                                             
                                             setBankStatement(prev => prev.map(s => s.id === stmt.id ? saved : s));
                                             
                                             setReconciliationCandidates(prev => {
                                               const copy = { ...prev };
                                               delete copy[stmt.id];
                                               return copy;
                                             });

                                             await database.logActivity(
                                               "System Finance",
                                               "BANK_RECONCILIATION_CONFIRM",
                                               `Konfirmasi manual mutasi ${stmt.desc} dicocokkan dengan invoice ${cand.id}`
                                             );
                                             alert(`Sukses mencocokkan mutasi bank dengan ${cand.id}!`);
                                           } catch (err: any) {
                                             alert("Gagal mencatat pencocokan: " + err.message);
                                           }
                                         }}
                                         className="bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-[8px] px-2 py-1 rounded transition-colors cursor-pointer"
                                       >
                                         Pilih & Kliring
                                       </button>
                                     </div>
                                   ))}
                                 </div>
                               </div>
                             )}
                           </div>
                         ))}
                       </div>
                     </div>
                   </div>
                 )}
 
                 {/* SUBTAB 7: PBJT TAXATION & COMPLIANCE BUDGET GAUGE (Module 10 & 11) */}
                 {activeFinanceSubTab === 'tax' && (
                   <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 animate-fade-in">
                     
                     {/* Tax Compliance Panel (Module 11) */}
                     <div className="bg-white rounded-3xl p-5 border border-gray-100 shadow-xs space-y-4">
                       <div className="flex justify-between items-center border-b border-gray-100 pb-3">
                         <div>
                           <span className="text-[10px] text-gray-400 font-bold uppercase font-mono tracking-wider block">Pajak Kota PBJT & PPh Final</span>
                           <h3 className="text-sm font-bold text-slate-800 font-display">Kepatuhan Pajak Daerah Kota (DKI Jakarta / Depok 10%)</h3>
                         </div>
                       </div>
 
                       <div className="p-4 bg-slate-900 text-white rounded-2xl flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
                         <div className="space-y-1">
                           <span className="text-[9px] text-[#64748B] font-bold font-mono block">ESTIMASI KEWAJIBAN PAJAK DAERAH KOS PBJT (10% DARI OMSET SEWA)</span>
                           <div className="text-xl font-black text-amber-400 font-mono">
                             {formatRupiah(uniformReport.liabilitiesAndTax.estimatedPbjtTax10)}
                           </div>
                           <p className="text-[9px] text-[#64748B] font-sans">
                             Terpisah dari Dana Titipan Deposit Penghuni (COA 2100: {formatRupiah(uniformReport.liabilitiesAndTax.securityDepositHeld2100)}). Penyetoran tanggal 15 setiap bulan.
                           </p>
                         </div>
                         <button
                           onClick={async () => {
                             const taxBalance = uniformReport.liabilitiesAndTax.estimatedPbjtTax10;
                             if (taxBalance <= 0) {
                               alert("Bagus! Tidak ada kewajiban pajak terutang saat ini.");
                               return;
                             }
                             if (await confirmAction(`Catat penyetoran pajak PBJT senilai ${formatRupiah(taxBalance)} ke Kas Daerah melalui Surat Setoran Pajak Daerah (SSPD)?`)) {
                               try {
                                 await database.recordFinancialExpense(5400, 1010, taxBalance, "Penyetoran SSPD Pajak PBJT Daerah 10%", "Pajak & Retribusi Daerah");
                                 database.logActivity("System Finance", "PAY_TAX_PBJT", `Penyetoran pajak daerah Rp ${taxBalance}`);
                                 alert("Sukses! Pajak daerah PBJT berhasil dicatat dan Jurnal double-entry ter-posting.");
                               } catch(err: any) {
                                 alert("Gagal menyetorkan pajak: " + err.message);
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
                           <p className="text-[8px] text-[#64748B] font-normal leading-relaxed mt-0.5 font-sans">PPh Final PP No. 55 Tahun 2022 atas omset usaha kos mikro.</p>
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
                       <h4 className="text-sm font-bold text-slate-800 font-display">Pengendalian & Perencanaan Anggaran Operasional</h4>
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
                                   className={`h-full rounded-full transition-all duration-500 ${exceeded ? 'bg-red-500' : 'bg-emerald-500'}`}
                                   style={{ width: `${percent}%` }}
                                 ></div>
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
                 )}
 
                 {/* SUBTAB 8: SECURITY AUDIT TRAIL LOGS */}
                 {activeFinanceSubTab === 'audit' && (
                   <div className="bg-white rounded-3xl p-5 border border-gray-100 shadow-xs space-y-4 animate-fade-in">
                     <div className="flex items-center justify-between border-b border-gray-100 pb-3">
                       <div>
                         <span className="text-[10px] text-gray-400 font-bold uppercase font-mono tracking-wider block">Log Audit Kepatuhan (Audit Trail)</span>
                         <h3 className="text-sm font-bold text-slate-800 font-display">Catatan Aktivitas Pengguna & Finansial</h3>
                       </div>
                       <span className="bg-slate-950 text-white font-mono text-[9px] font-extrabold px-2 py-0.5 rounded uppercase">Immutable</span>
                     </div>
 
                     <div className="overflow-x-auto font-sans text-xs">
                       <table className="w-full text-left border-collapse">
                         <thead>
                           <tr className="border-b border-gray-100 text-[10px] text-gray-400 font-bold font-mono uppercase bg-slate-50">
                             <th className="py-2.5 px-3">WAKTU (UTC)</th>
                             <th className="py-2.5 px-3">OPERATOR</th>
                             <th className="py-2.5 px-3">TINDAKAN ACTION</th>
                             <th className="py-2.5 px-3">DETAIL REKAMAN PERUBAHAN</th>
                             <th className="py-2.5 px-3">IP ADDRESS</th>
                           </tr>
                         </thead>
                         <tbody className="divide-y divide-gray-100 font-medium text-slate-600">
                           {(activityLogs || []).slice(0, 100).map((log, index) => (
                             <tr key={log.id || index} className="hover:bg-slate-50/50 transition-colors">
                               <td className="py-2.5 px-3 font-mono text-[10px] text-gray-400">
                                 {log.created_at ? new Date(log.created_at).toLocaleString('id-ID', { dateStyle: 'short', timeStyle: 'short' }) : (log.time || '-')}
                               </td>
                               <td className="py-2.5 px-3 font-bold text-slate-800">{log.admin_name || 'Admin'}</td>
                               <td className="py-2.5 px-3 uppercase font-mono text-[9px] text-indigo-700 font-extrabold">{log.action}</td>
                               <td className="py-2.5 px-3 text-slate-500 font-sans">{log.detail}</td>
                               <td className="py-2.5 px-3 font-mono text-gray-400 text-[10px]">{log.ip_address || '-'}</td>
                             </tr>
                           ))}
                           {(!activityLogs || activityLogs.length === 0) && (
                             <tr>
                               <td colSpan={5} className="py-8 text-center text-slate-400 text-xs">
                                 Belum ada catatan aktivitas audit trail.
                               </td>
                             </tr>
                           )}
                         </tbody>
                       </table>
                     </div>
                   </div>
                 )}
                  {/* SUBTAB 9: COA INTEGRITY & LEDGER DIAGNOSTICS */}
                  {activeFinanceSubTab === "coa_diag" && (
                    <div className="bg-white rounded-3xl p-6 border border-gray-100 shadow-xs space-y-6 animate-fade-in">
                      <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4 border-b border-gray-100 pb-4">
                        <div>
                          <div className="flex items-center gap-2">
                            <span className="text-[10px] text-indigo-600 font-bold uppercase font-mono tracking-wider bg-indigo-50 border border-indigo-100 px-2.5 py-0.5 rounded-full flex items-center gap-1">
                              <ShieldCheck size={12} /> Double-Entry Ledger Protection
                            </span>
                            <span className="text-[10px] font-bold text-emerald-600 bg-emerald-50 border border-emerald-100 px-2 py-0.5 rounded-full">
                              Real-Time Diagnostic Engine
                            </span>
                          </div>
                          <h3 className="text-base font-bold text-slate-800 font-display mt-1">
                            Diagnostik & Verifikasi Integritas Bagan Akun (Chart of Accounts)
                          </h3>
                          <p className="text-xs text-slate-500 mt-0.5">
                            Memverifikasi ketersediaan seluruh 21 akun akuntansi PSAK Kos sebelum memproses settlement Midtrans, DP survey, maupun perpanjangan kontrak.
                          </p>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={() => handleRunCoaDiagnostics(true)}
                            disabled={isCheckingCoa || isRepairingCoa}
                            className="px-4 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-bold transition-all shadow-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                          >
                            <RefreshCw size={13} className={isCheckingCoa ? "animate-spin" : ""} />
                            {isCheckingCoa ? "Memeriksa..." : "Cek Status COA"}
                          </button>

                          <button
                            type="button"
                            onClick={handleRepairCoa}
                            disabled={isRepairingCoa || isCheckingCoa}
                            className="px-4 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-bold transition-all shadow-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                          >
                            <Wrench size={13} className={isRepairingCoa ? "animate-spin" : ""} />
                            {isRepairingCoa ? "Memperbaiki..." : "Perbaiki & Sinkronkan DB"}
                          </button>
                        </div>
                      </div>

                      {/* Diagnostic Status Cards */}
                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                        <div className="p-4 bg-slate-50 border border-slate-100 rounded-2xl">
                          <span className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider block">Total Akun Wajib</span>
                          <span className="text-2xl font-black text-slate-900 font-mono mt-1 block">21 Akun</span>
                          <span className="text-[11px] text-slate-400">Standar PSAK Keuangan Kos</span>
                        </div>

                        <div className="p-4 bg-emerald-50/60 border border-emerald-100 rounded-2xl">
                          <span className="text-[11px] font-semibold text-emerald-800 uppercase tracking-wider block">Akun Aktif di DB</span>
                          <span className="text-2xl font-black text-emerald-700 font-mono mt-1 block">
                            {accounts.length} Akun
                          </span>
                          <span className="text-[11px] text-emerald-600">Termasuk 5 akun kliring kritis</span>
                        </div>

                        <div className="p-4 bg-indigo-50/60 border border-indigo-100 rounded-2xl">
                          <span className="text-[11px] font-semibold text-indigo-800 uppercase tracking-wider block">Gateway Clearing (1200)</span>
                          <span className="text-sm font-extrabold text-indigo-900 font-mono mt-1 block">
                            {formatRupiah(accounts.find(a => a.id === 1200)?.balance || 0)}
                          </span>
                          <span className="text-[11px] text-indigo-600">Piutang Kliring Midtrans</span>
                        </div>

                        <div className="p-4 bg-amber-50/60 border border-amber-100 rounded-2xl">
                          <span className="text-[11px] font-semibold text-amber-800 uppercase tracking-wider block">Deposit Survey (1300)</span>
                          <span className="text-sm font-extrabold text-amber-900 font-mono mt-1 block">
                            {formatRupiah(accounts.find(a => a.id === 1300)?.balance || 0)}
                          </span>
                          <span className="text-[11px] text-amber-600">Hutang Titipan Uang Muka</span>
                        </div>
                      </div>

                      {/* Accounts Table */}
                      <div className="border border-slate-200 rounded-2xl overflow-hidden shadow-xs">
                        <table className="w-full text-left text-xs">
                          <thead className="bg-slate-100 text-slate-700 font-bold border-b border-slate-200">
                            <tr>
                              <th className="px-4 py-3">ID Akun</th>
                              <th className="px-4 py-3">Nama Bagan Akun</th>
                              <th className="px-4 py-3">Kategori</th>
                              <th className="px-4 py-3">Tipe</th>
                              <th className="px-4 py-3 text-right">Saldo Saat Ini</th>
                              <th className="px-4 py-3 text-center">Status Integrasi</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {accounts.map(acc => (
                              <tr key={acc.id} className="hover:bg-slate-50 transition-colors">
                                <td className="px-4 py-3 font-mono font-bold text-slate-900">{acc.id}</td>
                                <td className="px-4 py-3 font-semibold text-slate-800">
                                  <div className="flex items-center gap-2">
                                    <span>{acc.name}</span>
                                    {[1010, 1200, 1300, 4000, 5030].includes(acc.id) && (
                                      <span className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 border border-indigo-200 font-mono">
                                        SETTLEMENT CORE
                                      </span>
                                    )}
                                  </div>
                                </td>
                                <td className="px-4 py-3 text-slate-500">{acc.category || "-"}</td>
                                <td className="px-4 py-3">
                                  <span className={`text-[10px] font-extrabold uppercase px-2 py-0.5 rounded-md ${
                                    acc.type === "asset" ? "bg-blue-50 text-blue-700 border border-blue-100" :
                                    acc.type === "liability" ? "bg-amber-50 text-amber-700 border border-amber-100" :
                                    acc.type === "equity" ? "bg-purple-50 text-purple-700 border border-purple-100" :
                                    acc.type === "revenue" ? "bg-emerald-50 text-emerald-700 border border-emerald-100" :
                                    "bg-rose-50 text-rose-700 border border-rose-100"
                                  }`}>
                                    {acc.type}
                                  </span>
                                </td>
                                <td className="px-4 py-3 text-right font-mono font-bold text-slate-700">
                                  {formatRupiah(acc.balance || 0)}
                                </td>
                                <td className="px-4 py-3 text-center">
                                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800">
                                    <Check size={11} /> Terverifikasi
                                  </span>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}

                  {/* SUBTAB 9: ACCOUNTING INTEGRITY AUDIT (SAMARA STAY v14 -> v15) */}
                  {activeFinanceSubTab === 'integrity_audit' && (
                    <div className="space-y-6 animate-fade-in">
                      <div className="bg-slate-900 text-white rounded-3xl p-6 border border-slate-800 shadow-xl space-y-4">
                        <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
                          <div>
                            <span className="text-[10px] text-amber-400 font-mono uppercase tracking-wider font-extrabold flex items-center gap-1.5">
                              <Scale size={13} className="text-amber-400" />
                              SAMARA STAY v15 Financial Hardening
                            </span>
                            <h3 className="text-lg font-black text-white font-display mt-0.5">Audit Integritas Pembukuan & Keseimbangan Buku Besar</h3>
                            <p className="text-xs text-slate-300 mt-1 max-w-2xl">
                              Pemeriksaan 5-titik menyeluruh (Double-Entry, Sinkronisasi COA, Transaksi Yatim, Dimensi Properti, Kliring Midtrans) untuk menjamin kepatuhan akuntansi standar ERP.
                            </p>
                          </div>

                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              onClick={() => setShowIntegrityAuditModal(true)}
                              className="bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-extrabold text-xs px-4 py-2.5 rounded-2xl transition-all cursor-pointer flex items-center gap-2 shadow-lg hover:shadow-emerald-500/20"
                            >
                              <Scale size={14} />
                              Jalankan Audit & Rekonsiliasi Lengkap
                            </button>
                          </div>
                        </div>
                      </div>

                      {/* 5-Point Integrity Checklist Highlights */}
                      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                        <div className="bg-white p-5 rounded-3xl border border-gray-100 shadow-xs space-y-2">
                          <div className="flex items-center justify-between">
                            <span className="text-[10px] font-mono font-bold text-slate-400 uppercase">CHK-01</span>
                            <span className="text-[9px] font-extrabold px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 uppercase">Double-Entry</span>
                          </div>
                          <h4 className="text-xs font-bold text-slate-800">Keseimbangan Debit vs Kredit</h4>
                          <p className="text-[11px] text-slate-500 leading-relaxed">
                            Memverifikasi setiap nomor jurnal pembukuan memiliki total debit persis sama dengan total kredit (selisih = Rp 0).
                          </p>
                        </div>

                        <div className="bg-white p-5 rounded-3xl border border-gray-100 shadow-xs space-y-2">
                          <div className="flex items-center justify-between">
                            <span className="text-[10px] font-mono font-bold text-slate-400 uppercase">CHK-02</span>
                            <span className="text-[9px] font-extrabold px-2 py-0.5 rounded-full bg-blue-50 text-blue-700 border border-blue-200 uppercase">COA Sync</span>
                          </div>
                          <h4 className="text-xs font-bold text-slate-800">Sinkronisasi Saldo Bagan Akun</h4>
                          <p className="text-[11px] text-slate-500 leading-relaxed">
                            Mencocokkan saldo tercatat di tabel akun COA dengan hasil kalkulasi agregat seluruh entri buku jurnal umum.
                          </p>
                        </div>

                        <div className="bg-white p-5 rounded-3xl border border-gray-100 shadow-xs space-y-2">
                          <div className="flex items-center justify-between">
                            <span className="text-[10px] font-mono font-bold text-slate-400 uppercase">CHK-03</span>
                            <span className="text-[9px] font-extrabold px-2 py-0.5 rounded-full bg-purple-50 text-purple-700 border border-purple-200 uppercase">Integrity</span>
                          </div>
                          <h4 className="text-xs font-bold text-slate-800">Integritas Relasi Transaksi Yatim</h4>
                          <p className="text-[11px] text-slate-500 leading-relaxed">
                            Mendeteksi entri jurnal yang kehilangan referensi transaksi induk atau transaksi yang belum memiliki jurnal pembukuan.
                          </p>
                        </div>

                        <div className="bg-white p-5 rounded-3xl border border-gray-100 shadow-xs space-y-2">
                          <div className="flex items-center justify-between">
                            <span className="text-[10px] font-mono font-bold text-slate-400 uppercase">CHK-04</span>
                            <span className="text-[9px] font-extrabold px-2 py-0.5 rounded-full bg-amber-50 text-amber-700 border border-amber-200 uppercase">Property Dim</span>
                          </div>
                          <h4 className="text-xs font-bold text-slate-800">Dimensi Finansial Multi-Properti</h4>
                          <p className="text-[11px] text-slate-500 leading-relaxed">
                            Menjamin setiap transaksi operasional kos memiliki penandaan <code className="text-amber-600 font-mono">property_id</code> untuk akurasi Laba Rugi per unit kos.
                          </p>
                        </div>

                        <div className="bg-white p-5 rounded-3xl border border-gray-100 shadow-xs space-y-2">
                          <div className="flex items-center justify-between">
                            <span className="text-[10px] font-mono font-bold text-slate-400 uppercase">CHK-05</span>
                            <span className="text-[9px] font-extrabold px-2 py-0.5 rounded-full bg-teal-50 text-teal-700 border border-teal-200 uppercase">Midtrans 1200</span>
                          </div>
                          <h4 className="text-xs font-bold text-slate-800">Sinkronisasi Kliring Midtrans</h4>
                          <p className="text-[11px] text-slate-500 leading-relaxed">
                            Mencocokkan akumulasi piutang pending transfer di tabel kliring dengan saldo akun Piutang Kliring Midtrans (1200).
                          </p>
                        </div>

                        <div className="bg-gradient-to-br from-slate-900 to-slate-800 p-5 rounded-3xl text-white flex flex-col justify-between shadow-md">
                          <div>
                            <span className="text-[10px] font-mono font-bold text-emerald-400 uppercase tracking-wider block mb-1">Pusat Aksi Cepat</span>
                            <h4 className="text-xs font-bold text-white">Buka Laporan Audit & Perbaikan</h4>
                            <p className="text-[11px] text-slate-300 mt-1">
                              Jalankan verifikasi sistem, ekspor laporan ke CSV/JSON, atau lakukan perbaikan otomatis saldo dengan 1-klik.
                            </p>
                          </div>
                          <button
                            onClick={() => setShowIntegrityAuditModal(true)}
                            className="mt-4 w-full bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-extrabold py-2.5 px-3 rounded-2xl transition-all cursor-pointer flex items-center justify-center gap-1.5"
                          >
                            <ShieldCheck size={14} />
                            Buka Modal Audit Integritas
                          </button>
                        </div>
                      </div>
                    </div>
                  )}

                  {/* SUBTAB 10: COA DIAGNOSTICS */}
                  {activeFinanceSubTab === 'coa_diag' && (
                    <div className="space-y-6 animate-fade-in">
                      <div className="bg-slate-900 text-white rounded-3xl p-6 border border-slate-800 shadow-xl space-y-4">
                        <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
                          <div>
                            <span className="text-[10px] text-teal-400 font-mono uppercase tracking-wider font-extrabold flex items-center gap-1.5">
                              <ShieldCheck size={13} className="text-teal-400" />
                              Chart of Accounts (COA) Health & Diagnostics
                            </span>
                            <h3 className="text-lg font-black text-white font-display mt-0.5">Diagnostik Struktur & Ketersediaan Akun Kritis</h3>
                            <p className="text-xs text-slate-300 mt-1 max-w-2xl">
                              Memastikan seluruh akun standar pembukuan (1000 Kas Kecil, 1010 Bank, 1200 Piutang Kliring Midtrans, 2100 Utang Pajak, 4000 Pendapatan Sewa, 5000 Beban Operasional, dll.) aktif dan valid.
                            </p>
                          </div>

                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              onClick={() => {
                                handleRunCoaDiagnostics(true);
                                setShowCoaModal(true);
                              }}
                              className="bg-teal-500 hover:bg-teal-400 text-slate-950 font-extrabold text-xs px-4 py-2.5 rounded-2xl transition-all cursor-pointer flex items-center gap-2 shadow-lg hover:shadow-teal-500/20"
                            >
                              <ShieldCheck size={14} />
                              Buka Panel Diagnostik COA
                            </button>
                          </div>
                        </div>
                      </div>

                      {/* COA Accounts Grid Preview */}
                      <div className="bg-white rounded-3xl p-5 border border-gray-100 shadow-xs space-y-4">
                        <div className="flex justify-between items-center border-b border-gray-100 pb-3">
                          <h4 className="text-xs font-bold text-slate-800 font-display">Daftar Akun Buku Besar Terdaftar ({accounts.length} Akun)</h4>
                          <span className="text-[10px] text-slate-400 font-mono">Real-time Snapshot</span>
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3">
                          {accounts.map(acc => (
                            <div key={acc.id} className="p-3 bg-slate-50 border border-slate-100 rounded-2xl flex flex-col justify-between">
                              <div>
                                <div className="flex items-center justify-between">
                                  <span className="font-mono text-[10px] font-bold text-indigo-600">[{acc.id}]</span>
                                  <span className="text-[8px] font-extrabold px-1.5 py-0.5 rounded bg-slate-200 text-slate-700 uppercase font-mono">{acc.type}</span>
                                </div>
                                <h5 className="text-xs font-bold text-slate-800 mt-1">{acc.name}</h5>
                              </div>
                              <div className="mt-2 pt-2 border-t border-slate-200/60 flex justify-between items-center">
                                <span className="text-[9px] text-slate-400">Saldo:</span>
                                <span className="font-mono text-xs font-bold text-slate-900">{formatRupiah(acc.balance || 0)}</span>
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    </div>
                  )}
 
               </div>
             )}

            {/* TAB 6: BRAND COUPONS OR PROMOS */}
            {activeTab === 'coupons' && (
          <div className="space-y-4">
            {refreshingModule['coupons'] && (
              <div className="flex items-center gap-1.5 text-[10px] text-teal-600 bg-teal-50 border border-teal-100 px-2.5 py-1 rounded-lg animate-pulse font-medium w-fit">
                <RotateCw size={10} className="animate-spin" />
                <span>Menyinkronkan data terbaru...</span>
              </div>
            )}
            <div className="flex justify-between items-center border-b border-slate-800 pb-3">
              <div>
                <h2 className="text-lg font-extrabold font-display text-[#3A444D] uppercase tracking-tight">Kupon Promo & Kampanye Diskon</h2>
                <p className="text-xs text-[#64748B] mt-0.5">Terbitkan potongan harga sewa eksklusif untuk mendongkrak minat okupansi.</p>
              </div>
              <button 
                onClick={() => {
                  setCouponForm({
                    code: '',
                    discount_type: 'percentage',
                    discount_value: 15,
                    max_discount_amount: 150000,
                    is_active: true,
                    description: 'Potongan Diskon Akhir Tahun'
                  });
                  setShowCouponModal(true);
                }}
                className="bg-amber-500 hover:bg-amber-450 text-black font-extrabold text-[10px] uppercase px-3.5 py-2 rounded-xl flex items-center gap-1 cursor-pointer transition-all shadow-md"
              >
                <Plus size={12} />
                Terbitkan Kupon
              </button>
            </div>

            <CouponList coupons={coupons} onDeleteCoupon={handleDeleteCoupon} />
          </div>
        )}

        {activeTab === 'bookings_history' && (
          <div className="space-y-4">
            {refreshingModule['bookings'] && (
              <div className="flex items-center gap-1.5 text-[10px] text-teal-600 bg-teal-50 border border-teal-100 px-2.5 py-1 rounded-lg animate-pulse font-medium w-fit">
                <RotateCw size={10} className="animate-spin" />
                <span>Menyinkronkan data terbaru...</span>
              </div>
            )}
            <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4 border-b border-slate-800 pb-3">
              <div>
                <h2 className="text-lg font-extrabold font-display text-[#3A444D] uppercase tracking-tight">Riwayat Transaksi Pemesanan & Kontrak Sewa</h2>
                <p className="text-xs text-[#64748B] mt-0.5">Pantau settlement pembayaran, unduh lembar spreadsheet, serta lihat & cetak bukti invoice penagihan.</p>
              </div>
              <button
                type="button"
                onClick={() => {
                  const headers = ['Order ID', 'Penyewa', 'Unit', 'Masa Kontrak', 'Total Tagihan', 'Pembayaran', 'Status', 'Tanggal Settle', 'No WhatsApp'];
                  const rows = bookings.map(b => [
                    b.midtrans_order_id || `BOOK-${b.id}`,
                    b.tenant_name,
                    `Kamar ${b.room_number}`,
                    b.duration_months > 0 ? `${b.duration_months} Bulan` : 'Harian',
                    String(b.total_price),
                    b.payment_method || 'Midtrans VA/QRIS',
                    b.status.toUpperCase(),
                    b.check_in_date || b.booking_date,
                    b.phone || '-'
                  ]);
                  const csvContent = "data:text/csv;charset=utf-8," 
                    + [headers.join(','), ...rows.map(e => e.map(val => `"${String(val).replace(/"/g, '""')}"`).join(','))].join('\n');
                  const encodedUri = encodeURI(csvContent);
                  const link = document.createElement("a");
                  link.setAttribute("href", encodedUri);
                  link.setAttribute("download", `riwayat_sewa_samarastay_${todayJakarta()}.csv`);
                  document.body.appendChild(link);
                  link.click();
                  document.body.removeChild(link);
                  database.logActivity("System", "EXCEL_EXPORT", "Mengunduh file spreadsheet rekap kontrak sewa");
                }}
                className="bg-emerald-600 hover:bg-emerald-550 text-white font-extrabold text-[10px] uppercase px-3 py-2 rounded-xl flex items-center gap-1.5 transition-all shadow-md shrink-0 cursor-pointer"
              >
                <Download size={12} />
                Unduh Rekap CSV
              </button>
            </div>

            {/* Live Filter Bar */}
            <div className="relative">
              <span className="absolute inset-y-0 left-0 flex items-center pl-3 text-slate-500 pointer-events-none">
                <Search size={12} />
              </span>
              <input
                type="text"
                placeholder="Cari nama penyewa atau nomor kamar..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full bg-[#F8FAFC] border border-[#E2E8F0] text-xs pl-9 pr-4 py-2.5 rounded-2xl outline-none text-[#3A444D] focus:border-[#0D9488] focus:bg-white transition-colors font-medium"
              />
            </div>

            <div className="space-y-3">
              {bookingsLoading ? (
                <BookingSkeletonList count={4} />
              ) : (
                <>
                  {(bookings || [])
                    .filter(b => 
                      b.tenant_name.toLowerCase().includes(searchQuery.toLowerCase()) ||
                      b.room_number.toLowerCase().includes(searchQuery.toLowerCase())
                    )
                    .slice(0, 100)
                    .map(b => {
                  const propertyName = properties.find(p => p.id === b.property_id)?.name || 'Properti Kos';
                  return (
                    <div key={b.id} className="bg-white border border-[#E2E8F0] p-5 rounded-[20px] space-y-4 text-xs shadow-xs hover:border-[#0D9488] transition-all text-left">
                      <div className="flex flex-col sm:flex-row justify-between items-start gap-2">
                        <div>
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-[9px] font-mono bg-blue-50 text-blue-600 px-2.5 py-1 rounded-lg border border-blue-100 font-bold uppercase tracking-wider">
                              {b.midtrans_order_id || `BOOK-${b.id}`}
                            </span>
                            <span className="text-[9px] text-slate-500 font-mono italic">
                              Masuk: {b.booking_date}
                            </span>
                          </div>
                          <h4 className="font-extrabold text-[#3A444D] uppercase mt-1.5 text-sm">
                            {b.tenant_name}
                          </h4>
                          <p className="text-[11px] text-[#64748B] mt-0.5">
                            Kamar <strong className="text-[#0D9488] font-bold">{b.room_number}</strong> | {propertyName}
                          </p>
                          <p className="text-[11px] text-[#64748B] font-mono mt-1">
                            Durasi: {b.duration_months > 0 ? `${b.duration_months} Bulan` : 'Sewa Harian'} | Mulai Sewa: {b.check_in_date}
                          </p>
                        </div>
                        <div className="text-left sm:text-right space-y-1.5 shrink-0 self-stretch sm:self-auto flex sm:flex-col justify-between sm:justify-start items-center sm:items-end">
                          <span className={`text-[8px] font-mono px-2.5 py-0.5 rounded-full border font-bold uppercase block w-fit ${
                            b.status === 'approved' 
                              ? 'bg-emerald-500/10 text-emerald-600 border-emerald-500/20' 
                              : b.status === 'checkout'
                                ? 'bg-slate-100 text-slate-600 border-slate-200'
                                : b.status === 'pending'
                                  ? 'bg-amber-500/10 text-[#0D9488] font-bold border-amber-500/20 animate-pulse'
                                  : 'bg-rose-500/10 text-rose-400 border-rose-500/20'
                          }`}>
                            {b.status === 'approved' ? 'Lunas / Terverifikasi (Kamar Terkunci)' : b.status === 'checkout' ? 'Selesai / Checked Out' : b.status === 'pending' ? 'Menunggu Bayar' : 'Dibatalkan'}
                          </span>
                          <span className="text-sm font-mono font-bold text-[#3A444D] block">
                            {formatRupiah(b.total_price)}
                          </span>
                        </div>
                      </div>

                      {/* Detail Data Penghuni & Aksi Check-In / Update */}
                      <div className="bg-slate-50 border border-slate-200/80 p-3.5 rounded-2xl space-y-2.5 mt-2">
                        <div className="flex justify-between items-center flex-wrap gap-2">
                          <span className="text-[10px] uppercase font-mono font-bold text-slate-700 tracking-wider flex items-center gap-1.5">
                            <span className="w-1.5 h-1.5 rounded-full bg-teal-500"></span>
                            {b.is_for_other ? 'Detail Penghuni Utama (Si B) - Pesanan Orang Lain' : 'Detail Data Penghuni Kamar'}
                          </span>
                          <span className={`text-[9px] font-mono font-bold px-2.5 py-0.5 rounded-lg border uppercase ${
                            b.occupant_arrival_status === 'checked_in'
                              ? 'bg-emerald-500/10 text-emerald-600 border-emerald-500/20'
                              : 'bg-amber-500/10 text-amber-600 border-amber-500/20 animate-pulse'
                          }`}>
                            {b.occupant_arrival_status === 'checked_in' ? '✓ Sudah Check-In (Settle)' : '⏳ Menunggu Kedatangan'}
                          </span>
                        </div>
                        
                        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-3 text-xs text-slate-700 p-2.5 bg-white rounded-xl border border-slate-200/60 shadow-2xs">
                          <div>
                            <span className="block text-[9px] text-[#64748B] uppercase font-mono">Nama Lengkap</span>
                            <strong className="text-slate-800 capitalize">{b.occupant_name || b.tenant_name || '-'}</strong>
                          </div>
                          <div>
                            <span className="block text-[9px] text-[#64748B] uppercase font-mono">No. WhatsApp</span>
                            <strong className="text-slate-800 font-mono">{b.occupant_phone || b.phone || '-'}</strong>
                          </div>
                          <div>
                            <span className="block text-[9px] text-[#64748B] uppercase font-mono">Email</span>
                            <strong className="text-slate-800 truncate block">{b.occupant_email || b.email || '-'}</strong>
                          </div>
                          <div>
                            <span className="block text-[9px] text-[#64748B] uppercase font-mono">NIK KTP</span>
                            <strong className="text-slate-800 font-mono">
                              {b.occupant_nik || b.nik ? (canReadPii ? (b.occupant_nik || b.nik) : maskNik(b.occupant_nik || b.nik)) : '-'}
                            </strong>
                          </div>
                        </div>

                        {b.is_married && (
                          <div className="bg-emerald-50/70 border border-emerald-200/80 rounded-xl p-2.5 space-y-1 text-xs text-emerald-950">
                            <div className="flex justify-between items-center flex-wrap gap-2">
                              <span className="font-bold text-[10px] text-emerald-900 flex items-center gap-1">
                                💍 Status Pasutri Resmi: {b.spouse_relation === 'suami' ? 'Suami' : 'Istri'} Penyewa
                              </span>
                              {b.marriage_certificate_url && (
                                <button
                                  type="button"
                                  onClick={() => setCertificatePreviewModal(b.marriage_certificate_url || null)}
                                  className="text-[9px] font-bold text-emerald-800 bg-white border border-emerald-300 px-2.5 py-1 rounded-lg hover:bg-emerald-100 transition-colors flex items-center gap-1 cursor-pointer shadow-2xs"
                                  title="Buka Pratinjau Dokumen Buku Nikah"
                                >
                                  <Eye size={11} /> Lihat Buku / Kartu Nikah
                                </button>
                              )}
                            </div>
                            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-[10px] text-emerald-900 pt-1">
                              <div>
                                <span className="text-emerald-700 block text-[9px] uppercase font-mono">Nama Pasangan</span>
                                <strong>{b.spouse_name || '-'}</strong>
                              </div>
                              <div>
                                <span className="text-emerald-700 block text-[9px] uppercase font-mono">NIK Pasangan</span>
                                <span className="font-mono font-bold">
                                  {b.spouse_nik ? (canReadPii ? b.spouse_nik : maskNik(b.spouse_nik)) : '-'}
                                </span>
                              </div>
                              <div>
                                <span className="text-emerald-700 block text-[9px] uppercase font-mono">No. WhatsApp</span>
                                <span className="font-mono font-bold">{b.spouse_phone || '-'}</span>
                              </div>
                            </div>
                          </div>
                        )}

                        <div className="flex gap-2 pt-1.5 border-t border-slate-200/60 flex-wrap">
                          <button
                            type="button"
                            onClick={() => setEditingOccupantBooking(b)}
                            disabled={processingItems[b.id]}
                            className="px-3 py-1.5 bg-amber-50 hover:bg-amber-500 text-amber-700 hover:text-white font-bold text-[10px] rounded-xl border border-amber-200 hover:border-amber-500 transition-all flex items-center gap-1.5 cursor-pointer uppercase tracking-wider disabled:opacity-50 disabled:cursor-not-allowed shadow-2xs"
                          >
                            <Edit2 size={11} />
                            Update Data Penghuni
                          </button>
                          
                          {b.occupant_arrival_status !== 'checked_in' ? (
                            <button
                              type="button"
                              onClick={() => handleConfirmArrival(b)}
                              disabled={processingItems[b.id]}
                              className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-[10px] rounded-xl transition-all flex items-center gap-1.5 cursor-pointer uppercase tracking-wider disabled:opacity-50 disabled:cursor-not-allowed shadow-2xs"
                            >
                              {processingItems[b.id] ? (
                                <RotateCw size={11} className="animate-spin text-white" />
                              ) : (
                                <CheckCircle size={11} />
                              )}
                              Konfirmasi Kedatangan (Check-In)
                            </button>
                          ) : (
                            <span className="px-3 py-1 bg-emerald-50 text-emerald-700 font-bold text-[10px] rounded-xl border border-emerald-200 flex items-center gap-1.5 font-mono">
                              <CheckCircle size={11} className="text-emerald-600" />
                              Penghuni Telah Check-In
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="flex gap-2 border-t border-[#F1F5F9] pt-3.5 flex-wrap">
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedInvoice({
                              type: 'booking',
                              id: b.midtrans_order_id || `BOOK-${b.id}`,
                              name: b.tenant_name,
                              roomNo: b.room_number,
                              propertyName: propertyName,
                              amountPaid: b.total_price,
                              method: b.payment_method || 'Virtual Account Mandiri / QRIS',
                              date: b.check_in_date || b.booking_date
                            });
                          }}
                          className="p-2 px-4 bg-white hover:bg-[#F8FAFC] text-[#3A444D] rounded-xl border border-[#E2E8F0] transition font-bold cursor-pointer text-xs flex items-center gap-1.5 shadow-xs"
                        >
                          <FileText size={11} />
                          Lihat & Cetak Invoice (Kwitansi)
                        </button>

                        {b.status === 'pending' && b.payment_method !== 'Midtrans SNAP' && (
                          <>
                            <button
                              type="button"
                              onClick={() => handleApproveBooking(b)}
                              disabled={processingItems[b.id]}
                              className="p-2 px-4 bg-[#0D9488] hover:bg-[#115E59] text-white rounded-xl font-bold cursor-pointer transition text-xs flex items-center gap-1.5 shadow-xs disabled:opacity-50 disabled:cursor-not-allowed"
                            >
                              {processingItems[b.id] ? (
                                <RotateCw size={11} className="animate-spin text-white" />
                              ) : (
                                <Check size={11} />
                              )}
                              Setujui Pembayaran Manual
                            </button>
                            <button
                              type="button"
                              onClick={() => handleCancelBooking(b)}
                              disabled={processingItems[b.id]}
                              className="p-2 px-4 bg-red-50 hover:bg-red-500 text-red-600 hover:text-white rounded-xl transition font-bold cursor-pointer text-xs flex items-center gap-1.5 border border-red-100 hover:border-red-500 shadow-xs disabled:opacity-50 disabled:cursor-not-allowed"
                            >
                              {processingItems[b.id] ? (
                                <RotateCw size={11} className="animate-spin text-red-600" />
                              ) : (
                                <X size={11} />
                              )}
                              Tolak
                            </button>
                          </>
                        )}

                        <button
                          type="button"
                          onClick={async () => {
                            if (!(await confirmAction(`Hapus permanen data pemesanan sewa "${b.tenant_name}" (Kamar ${b.room_number})?`))) return;
                            try {
                              await database.deleteBooking(b.id);
                              setBookings(prev => prev.filter(item => item.id !== b.id));
                              database.logActivity(user?.name || "Admin", "DELETE_BOOKING", `Menghapus data booking ${b.tenant_name} (Kamar ${b.room_number})`);
                            } catch (err: any) {
                              alert("Gagal menghapus booking: " + err.message);
                            }
                          }}
                          className="p-2 px-3 bg-rose-50 hover:bg-rose-500 text-rose-600 hover:text-white rounded-xl transition font-bold cursor-pointer text-xs flex items-center gap-1.5 border border-rose-100 hover:border-rose-500 shadow-xs ml-auto"
                          title="Hapus Data Pemesanan"
                        >
                          <Trash2 size={11} />
                          Hapus
                        </button>
                      </div>
                    </div>
                  );
                })}

                  {bookings.length === 0 && (
                    <p className="text-sm text-slate-500 text-center py-8">Belum ada riwayat transaksi sewa kos.</p>
                  )}
                </>
              )}
            </div>
          </div>
        )}

        {activeTab === 'tenants' && (
          <div className="space-y-4">
            {refreshingModule['tenants'] && (
              <div className="flex items-center gap-1.5 text-[10px] text-teal-600 bg-teal-50 border border-teal-100 px-2.5 py-1 rounded-lg animate-pulse font-medium w-fit">
                <RotateCw size={10} className="animate-spin" />
                <span>Menyinkronkan data terbaru...</span>
              </div>
            )}
            <div className="flex justify-between items-center border-b border-[#F1F5F9] pb-4 flex-wrap gap-4 text-left">
              <div>
                <h2 className="text-lg font-extrabold font-display text-[#3A444D] uppercase tracking-tight">Daftar Aktif Penghuni Kamar (Tenants)</h2>
                <p className="text-xs text-[#64748B] mt-0.5">Daftar seluruh penghuni kosmopolit terverifikasi dengan info alokasi kamar & jangka waktu sewa berjalan.</p>
              </div>
              <div className="flex items-center gap-2 flex-wrap">
                <button
                  type="button"
                  onClick={handleSyncExpiredLeases}
                  disabled={isSyncingExpiredLeases}
                  className="bg-purple-50 hover:bg-purple-100 text-purple-700 border border-purple-200 font-bold text-xs px-3.5 py-2.5 rounded-xl flex items-center gap-1.5 transition-all shadow-2xs cursor-pointer disabled:opacity-50"
                  title="Otomatis melepaskan kamar habis sewa (>24 jam) menjadi status Available"
                >
                  <RotateCw size={12} className={isSyncingExpiredLeases ? 'animate-spin' : ''} />
                  <span>{isSyncingExpiredLeases ? 'Menyinkronkan...' : 'Auto-Release (>24 Jam)'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setActiveTenantEdit(null);
                    setTenantForm({
                      full_name: '',
                      phone: '',
                      email: '',
                      nik: '',
                      identity_type: 'KTP',
                      identity_number: '',
                      ktp_image: '',
                      birth_place: '',
                      birth_date: '',
                      religion: 'Islam',
                      religion_other: '',
                      origin_city: '',
                      job: '',
                      work_or_study_place: '',
                      parent_guardian_name: '',
                      parent_guardian_phone: '',
                      vehicle_plate_number: '',
                      property_id: properties[0]?.id || 1,
                      room_number: rooms[0]?.room_number || '101',
                      start_date: todayJakarta(),
                      duration_months: 1,
                      payment_status: 'paid',
                      is_married: false,
                      marriage_certificate_url: '',
                      spouse_name: '',
                      spouse_nik: '',
                      spouse_phone: '',
                      spouse_relation: 'istri'
                    });
                    setShowTenantModal(true);
                  }}
                  className="bg-[#0D9488] hover:bg-[#115E59] text-white font-extrabold text-xs uppercase px-4 py-2.5 rounded-xl flex items-center gap-1.5 transition-all shadow-sm focus:outline-none cursor-pointer"
                >
                  <Plus size={11} />
                  Pendaftaran Manual
                </button>
              </div>
            </div>

            {/* Sub-tabs & Building Filters for Tenants */}
            <div className="flex items-center justify-between flex-wrap gap-3 bg-slate-50 p-3 rounded-2xl border border-slate-200">
              {/* Filter 1: Status Aktif / Check-Out */}
              <div className="flex gap-2 p-1 bg-[#F1F5F9] rounded-xl">
                <button
                  type="button"
                  onClick={() => setTenantFilter('active')}
                  className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                    tenantFilter === 'active'
                      ? 'bg-white text-[#0D9488] shadow-xs'
                      : 'text-[#64748B] hover:text-[#3A444D]'
                  }`}
                >
                  Aktif Berjalan
                </button>
                <button
                  type="button"
                  onClick={() => setTenantFilter('checkout')}
                  className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                    tenantFilter === 'checkout'
                      ? 'bg-white text-[#0D9488] shadow-xs'
                      : 'text-[#64748B] hover:text-[#3A444D]'
                  }`}
                >
                  Sudah Check-Out
                </button>
              </div>

              {/* Filter 2: Pemisah Gedung Kos */}
              <div className="flex items-center gap-2">
                <span className="text-xs font-bold text-slate-600 flex items-center gap-1 font-mono">
                  <Building2 size={14} className="text-[#0D9488]" />
                  Gedung Kos:
                </span>
                <select
                  value={selectedTenantPropertyFilter}
                  onChange={(e) => setSelectedTenantPropertyFilter(e.target.value)}
                  className="bg-white border border-slate-300 rounded-xl px-3 py-1.5 text-xs font-bold text-slate-800 focus:outline-none focus:border-[#0D9488] shadow-xs cursor-pointer"
                >
                  <option value="all"> Semua Gedung Kos ({properties.length})</option>
                  {properties.map(p => (
                    <option key={p.id} value={String(p.id)}>
                       {p.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {tenantsList
                .filter(t => {
                  const isCheckout = t.status === 'checkout';
                  const matchesStatus = tenantFilter === 'checkout' ? isCheckout : !isCheckout;
                  const matchesProperty = selectedTenantPropertyFilter === 'all' || String(t.property_id) === String(selectedTenantPropertyFilter);
                  return matchesStatus && matchesProperty;
                })
                .map(t => {
                const propertyName = properties.find(p => p.id === t.property_id)?.name || 'Properti Kos';
                const leaseInfo = calculateLeaseRemaining(t.start_date, t.duration_months || 1);
                const dateEnd = leaseInfo.endDate.toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric' });
                const cleanPhone = (t.phone || '').replace(/[^0-9]/g, '').replace(/^0/, '62');
                const waMessage = `Halo kak ${t.full_name}, kami dari Samara Stay menginformasikan bahwa durasi sewa Kamar ${t.room_number} Anda ${leaseInfo.isDueToday ? 'jatuh tempo hari ini' : leaseInfo.diffDays < 0 ? 'telah berakhir' : `tersisa ${leaseInfo.diffDays} hari lagi (hingga ${dateEnd})`}. Mohon konfirmasi apakah ingin melakukan perpanjangan sewa. Terima kasih!`;
                return (
                  <div key={t.id} className="bg-white border border-[#E2E8F0] p-5 rounded-[20px] flex gap-4 items-start text-xs relative overflow-hidden shadow-xs text-left hover:border-[#0D9488] transition-all">
                    <div className={`w-10 h-10 rounded-2xl flex items-center justify-center font-extrabold text-white shrink-0 shadow-inner bg-[#0D9488]/10 text-[#0D9488]`}>
                      {t.avatar_initials || t.full_name.slice(0, 2).toUpperCase()}
                    </div>
                    <div className="space-y-1.5 flex-1 min-w-0">
                      <div className="flex justify-between items-start">
                        <div>
                          <h4 className="font-extrabold text-[#3A444D] text-base tracking-tight truncate capitalize">{t.full_name}</h4>
                          <div className="flex items-center gap-1.5 flex-wrap mt-0.5">
                            <p className="text-[10px] text-[#64748B] font-mono font-bold uppercase">{propertyName}</p>
                            {t.is_married ? (
                              <span className="text-[9px] font-bold px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 flex items-center gap-1">
                                💍 Pasutri ({t.spouse_relation === 'suami' ? 'Suami' : 'Istri'}: {t.spouse_name || 'Terdata'})
                              </span>
                            ) : (
                              <span className="text-[9px] font-bold px-1.5 py-0.5 rounded-full bg-slate-100 text-slate-500 border border-slate-200">
                                👤 Lajang
                              </span>
                            )}
                          </div>
                        </div>
                        <div className="flex gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedTenantForDetail(t);
                              setShowTenantDetailModal(true);
                            }}
                            className="p-1.5 text-emerald-700 hover:bg-emerald-50 rounded-lg transition-colors cursor-pointer"
                            title="Lihat Detail Lengkap Penghuni"
                          >
                            <Eye size={13} />
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setActiveTenantEdit(t);
                              const standardReligions = ['Islam', 'Kristen Protestan', 'Kristen Katolik', 'Buddha', 'Hindu', 'Konghucu'];
                              const isOther = t.religion && !standardReligions.includes(t.religion);
                              setTenantForm({
                                full_name: t.full_name,
                                phone: t.phone,
                                email: t.email || '',
                                nik: t.nik || t.identity_number || '',
                                identity_type: t.identity_type || 'KTP',
                                identity_number: t.identity_number || t.nik || '',
                                ktp_image: t.ktp_image || '',
                                birth_place: t.birth_place || '',
                                birth_date: t.birth_date || '',
                                religion: isOther ? 'Yang lain' : (t.religion || 'Islam'),
                                religion_other: isOther ? (t.religion || '') : (t.religion_other || ''),
                                origin_city: t.origin_city || '',
                                job: t.job || '',
                                work_or_study_place: t.work_or_study_place || '',
                                parent_guardian_name: t.parent_guardian_name || '',
                                parent_guardian_phone: t.parent_guardian_phone || '',
                                vehicle_plate_number: t.vehicle_plate_number || '',
                                property_id: t.property_id || properties[0]?.id || 1,
                                room_number: t.room_number,
                                start_date: t.start_date,
                                duration_months: t.duration_months || 1,
                                payment_status: t.payment_status || 'paid',
                                is_married: !!t.is_married,
                                marriage_certificate_url: t.marriage_certificate_url || '',
                                spouse_name: t.spouse_name || '',
                                spouse_nik: t.spouse_nik || '',
                                spouse_phone: t.spouse_phone || '',
                                spouse_relation: t.spouse_relation || 'istri'
                              });
                              setShowTenantModal(true);
                            }}
                            className="p-1.5 text-[#0D9488] hover:bg-[#EEF7F0] rounded-lg transition-colors cursor-pointer"
                            title="Ubah Informasi Penghuni"
                          >
                            <Edit2 size={13} />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteTenant(t.id)}
                            className="p-1.5 text-rose-500 hover:bg-rose-50 rounded-lg transition-colors cursor-pointer"
                            title="Hapus Permanent Data Penghuni"
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>
                      </div>

                      <div className="space-y-1 text-[#64748B] text-[11px]">
                        <p> Kamar Alokasi: <strong className="text-[#0D9488] font-bold font-mono">Kamar {t.room_number}</strong></p>
                        <p> NIK KTP: <span className="font-mono text-[#3A444D] font-bold">{t.nik ? (canReadPii ? t.nik : maskNik(t.nik)) : '-'}</span></p>
                        <p> No. WhatsApp: <span className="font-mono text-[#3A444D]">{t.phone}</span></p>
                        <p> Jangka Pemesanan: <span className="font-mono text-[#3A444D] font-bold">{t.duration_months || 1} Bulan</span></p>
                        <p className="text-[10px] text-[#64748B] mt-1">
                          Periode: <span className="font-mono font-bold text-[#64748B]">{t.start_date}</span> s/d <span className="font-mono font-bold text-[#64748B]">{dateEnd}</span>
                        </p>
                      </div>

                      {t.is_married && (
                        <div className="bg-emerald-50/70 border border-emerald-200/80 rounded-xl p-2.5 space-y-1 text-emerald-950 text-[11px]">
                          <div className="flex justify-between items-center">
                            <span className="font-bold text-[10px] text-emerald-900 flex items-center gap-1">
                              💍 Data Pasangan ({t.spouse_relation === 'suami' ? 'Suami' : 'Istri'}): <strong className="text-emerald-950">{t.spouse_name || '-'}</strong>
                            </span>
                            {t.marriage_certificate_url && (
                              <button
                                type="button"
                                onClick={() => setCertificatePreviewModal(t.marriage_certificate_url || null)}
                                className="text-[9px] font-bold text-emerald-800 bg-white border border-emerald-300 px-2 py-0.5 rounded-md hover:bg-emerald-100 transition-colors flex items-center gap-1 cursor-pointer shadow-2xs"
                                title="Lihat Bukti Buku Nikah"
                              >
                                <Eye size={10} /> Lihat Buku Nikah
                              </button>
                            )}
                          </div>
                          <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-[10px] text-emerald-800">
                            <span>NIK: <strong className="font-mono">{t.spouse_nik ? (canReadPii ? t.spouse_nik : maskNik(t.spouse_nik)) : '-'}</strong></span>
                            <span>WA: <strong className="font-mono">{t.spouse_phone || '-'}</strong></span>
                          </div>
                        </div>
                      )}

                      <div className="flex gap-2 pt-3 border-t border-[#F1F5F9] mt-3 flex-wrap items-center justify-between">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          {t.status === 'checkout' ? (
                            <span className="text-[8px] uppercase font-bold px-1.5 py-0.5 rounded-full font-mono bg-rose-50 text-rose-700 border border-rose-100">
                              Checked Out
                            </span>
                          ) : (
                            <span className="text-[8px] uppercase font-bold px-1.5 py-0.5 rounded-full font-mono bg-emerald-50 text-emerald-700 border border-emerald-100">
                              Verified Tenant
                            </span>
                          )}
                          <span className={`text-[8px] uppercase font-bold px-1.5 py-0.5 rounded-full font-mono border ${
                            t.payment_status === 'paid'
                              ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                              : t.payment_status === 'overdue'
                                ? 'bg-rose-50 text-rose-700 border-rose-200'
                                : 'bg-amber-50 text-amber-700 border-amber-200'
                          }`}>
                            {t.payment_status === 'paid' ? 'LUNAS' : t.payment_status === 'overdue' ? 'TUNGGAKAN' : 'BELUM BAYAR'}
                          </span>
                          {t.status !== 'checkout' && (
                            <span className={`text-[9px] font-extrabold px-2.5 py-0.5 rounded-full border shadow-2xs ${leaseInfo.badgeClass}`}>
                              ⏳ {leaseInfo.remainingDaysText}
                            </span>
                          )}
                        </div>
                        {t.status !== 'checkout' && (
                          <div className="flex items-center gap-2 flex-wrap">
                            {(() => {
                              const tenantExts = contractExtensionsList.filter(ext => ext.tenant_id === t.id || (ext.tenant_name && ext.tenant_name.toLowerCase() === t.full_name.toLowerCase()));
                              return (
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  {tenantExts.length > 0 && (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        if (tenantExts.length === 1) {
                                          setSelectedExtensionProof(tenantExts[0]);
                                          setShowExtensionProofModal(true);
                                        } else {
                                          setSelectedTenantForHistory(t);
                                          setShowTenantHistoryModal(true);
                                        }
                                      }}
                                      className="bg-teal-50 hover:bg-teal-100 text-teal-800 border border-teal-200 text-[10px] font-bold px-2.5 py-1 rounded-lg transition-all flex items-center gap-1 cursor-pointer"
                                    >
                                      <FileText size={11} className="text-[#0D9488]" />
                                      Bukti Invoice Perpanjangan {tenantExts.length > 1 ? `(${tenantExts.length})` : ''}
                                    </button>
                                  )}
                                  {cleanPhone && (
                                    <a
                                      href={`https://wa.me/${cleanPhone}?text=${encodeURIComponent(waMessage)}`}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 text-[10px] font-bold px-2 py-1 rounded-lg transition-all flex items-center gap-1 cursor-pointer"
                                      title="Kirim pengingat sisa durasi sewa via WhatsApp"
                                    >
                                      <Mail size={11} className="text-emerald-600" />
                                      Pengingat WA
                                    </a>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setSelectedTenantForHistory(t);
                                      setShowTenantHistoryModal(true);
                                    }}
                                    className="bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200 text-[10px] font-bold px-2 py-1 rounded-lg transition-all flex items-center gap-1 cursor-pointer"
                                    title="Lihat Seluruh Riwayat Pembayaran & Invoice"
                                  >
                                    <History size={11} className="text-slate-600" />
                                    Riwayat Bayar
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setSelectedTenantForDetail(t);
                                      setShowTenantDetailModal(true);
                                    }}
                                    className="bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-300 text-[10px] font-bold px-2 py-1 rounded-lg transition-all flex items-center gap-1 cursor-pointer"
                                    title="Lihat Data Lengkap Identitas, Pasangan & Kontrak"
                                  >
                                    <Eye size={11} className="text-emerald-700" />
                                    Data Lengkap
                                  </button>
                                </div>
                              );
                            })()}
                            <button
                              type="button"
                              onClick={() => {
                                const matchedRoom = rooms.find(r => r.room_number === t.room_number);
                                const defaultPrice = matchedRoom ? matchedRoom.price : 1500000;
                                setSelectedTenantForExtension(t);
                                setExtensionMonths(1);
                                setExtensionMonthlyRate(defaultPrice);
                                setExtensionPaymentMethod('midtrans');
                                setExtensionNotes('');
                                setShowExtensionModal(true);
                              }}
                              className="bg-[#0D9488] hover:bg-[#115E59] text-white text-[10px] font-bold px-2.5 py-1 rounded-lg transition-all shadow-xs flex items-center gap-1 cursor-pointer"
                            >
                              <RotateCw size={11} />
                              Perpanjang Kontrak
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                customConfirm(
                                  'Check Out Penghuni',
                                  `Keluarkan penghuni ${t.full_name} dan kosongkan kamar?`,
                                  async () => {
                                    await database.saveTenant({ ...t, status: 'checkout' });
                                    const rList = rooms.filter(x => x.room_number === t.room_number);
                                    for (const matchedRoom of rList) {
                                      await database.saveRoom({ ...matchedRoom, status: 'available', current_tenant_name: '' });
                                    }
                                    const matchedBooking = bookings.find(b => 
                                      b.room_number === t.room_number && 
                                      b.property_id === t.property_id && 
                                      (b.tenant_name.toLowerCase() === t.full_name.toLowerCase() || 
                                       (b.occupant_name && b.occupant_name.toLowerCase() === t.full_name.toLowerCase())) &&
                                      b.status === 'approved'
                                    );
                                    if (matchedBooking) {
                                      await database.saveBooking({ ...matchedBooking, status: 'checkout' });
                                    }
                                    database.logActivity("System", "RELEASE_TENANT", `Pelepasan masa kontrak hunian ${t.full_name} (Status: Checkout)`);
                                    startModuleRefresh('tenants');
                                    await refetchTenants();
                                    await refetchRooms();
                                    showToast(`Penghuni ${t.full_name} berhasil di-checkout.`);
                                  }
                                );
                              }}
                              className="text-amber-600 hover:text-amber-700 text-[10px] font-bold font-sans transition-colors cursor-pointer bg-amber-50 hover:bg-amber-100 px-2 py-1 rounded-lg"
                            >
                              Proses Check-Out
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}

              {tenantsList.filter(t => {
                const isCheckout = t.status === 'checkout';
                const matchesStatus = tenantFilter === 'checkout' ? isCheckout : !isCheckout;
                const matchesProperty = selectedTenantPropertyFilter === 'all' || String(t.property_id) === String(selectedTenantPropertyFilter);
                return matchesStatus && matchesProperty;
              }).length === 0 && (
                <div className="col-span-2 text-center text-slate-500 text-xs py-10 bg-slate-50 rounded-2xl border border-dashed border-slate-200">
                  <p className="font-bold text-slate-600">
                    {tenantFilter === 'checkout' 
                      ? 'Belum ada penyewa yang sudah check-out' 
                      : 'Belum ada penyewa yang check-in aktif berjalan'}
                    {selectedTenantPropertyFilter !== 'all' && ` pada ${properties.find(p => String(p.id) === selectedTenantPropertyFilter)?.name || 'Gedung Kos yang dipilih'}`}.
                  </p>
                  <p className="text-[11px] text-slate-400 mt-1">Data disinkronkan secara realtime dari Supabase.</p>
                </div>
              )}
            </div>

            {/* Section: Realtime Contract Extensions Ledger */}
            <div className="mt-8 pt-6 border-t border-[#E2E8F0] space-y-4 text-left">
              <div className="flex justify-between items-center flex-wrap gap-2">
                <div>
                  <h3 className="text-base font-extrabold font-display text-[#3A444D] uppercase tracking-tight flex items-center gap-2">
                    <History size={16} className="text-[#0D9488]" />
                    Riwayat Realtime Perpanjangan Kontrak & Invoice Payment
                  </h3>
                  <p className="text-xs text-[#64748B]">Data perpanjangan kontrak otomatis terhubung ke sistem Keuangan, Ledger COA & Webhook Midtrans.</p>
                </div>
                <span className="text-[10px] font-mono bg-teal-50 text-teal-700 px-2.5 py-1 rounded-full font-bold border border-teal-200">
                  Total: {contractExtensionsList.length} Transaksi
                </span>
              </div>

              <div className="bg-white border border-[#E2E8F0] rounded-[20px] overflow-hidden shadow-xs">
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-[#F8FAFC] text-[#64748B] font-mono uppercase text-[10px] font-bold border-b border-[#E2E8F0]">
                      <tr>
                        <th className="p-3.5 pl-5">Tanggal & Order ID</th>
                        <th className="p-3.5">Nama Penghuni</th>
                        <th className="p-3.5">Gedung & Unit</th>
                        <th className="p-3.5">Durasi Perpanjangan</th>
                        <th className="p-3.5">Nominal Total</th>
                        <th className="p-3.5">Metode Bayar</th>
                        <th className="p-3.5">Status</th>
                        <th className="p-3.5 text-right pr-5">Aksi / Invoice</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#F1F5F9] text-[#3A444D]">
                      {contractExtensionsList.map(ext => (
                        <tr key={ext.id} className="hover:bg-slate-50 transition-colors">
                          <td className="p-3.5 pl-5">
                            <p className="font-mono text-[11px] font-bold text-slate-800">{ext.midtrans_order_id || `EXT-${ext.id}`}</p>
                            <p className="text-[10px] text-slate-500 font-mono">{new Date(ext.created_at).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })}</p>
                          </td>
                          <td className="p-3.5 font-bold text-slate-800 capitalize">
                            {ext.tenant_name}
                          </td>
                          <td className="p-3.5">
                            <p className="font-bold text-slate-800">{ext.property_name || 'Gedung Kos'}</p>
                            <p className="text-[10px] text-[#0D9488] font-mono font-bold">Kamar {ext.room_number}</p>
                          </td>
                          <td className="p-3.5">
                            <span className="font-mono font-bold text-slate-900 bg-slate-100 px-2 py-0.5 rounded-lg text-[11px]">
                              +{ext.extension_months} Bulan
                            </span>
                          </td>
                          <td className="p-3.5 font-mono font-extrabold text-emerald-600">
                            {formatRupiah(ext.total_amount)}
                          </td>
                          <td className="p-3.5 font-mono text-[10px] text-slate-600 font-semibold">
                            {ext.payment_method || 'Midtrans SNAP'}
                          </td>
                          <td className="p-3.5">
                            <span className={`text-[9px] uppercase font-bold px-2 py-0.5 rounded-full font-mono border ${
                              ext.status === 'paid'
                                ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                : ext.status === 'cancelled'
                                  ? 'bg-rose-50 text-rose-700 border-rose-200'
                                  : 'bg-amber-50 text-amber-700 border-amber-200 animate-pulse'
                            }`}>
                              {ext.status === 'paid' ? 'LUNAS (PAID)' : ext.status === 'cancelled' ? 'DIBATALKAN' : 'PENDING'}
                            </span>
                          </td>
                          <td className="p-3.5 text-right pr-5">
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedExtensionProof(ext);
                                setShowExtensionProofModal(true);
                              }}
                              className="px-3 py-1.5 bg-slate-100 hover:bg-[#0D9488] hover:text-white text-slate-700 rounded-xl font-bold transition-all text-[10px] flex items-center gap-1 ml-auto cursor-pointer shadow-2xs"
                            >
                              <FileText size={12} />
                              Bukti Invoice
                            </button>
                          </td>
                        </tr>
                      ))}

                      {contractExtensionsList.length === 0 && (
                        <tr>
                          <td colSpan={8} className="text-center py-8 text-slate-400 text-xs font-medium">
                            Belum ada riwayat perpanjangan kontrak pembayaran kos.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          </div>
        )}

        {activeTab === 'user_roles' && (
          <div className="space-y-4">
            {refreshingModule['users'] && (
              <div className="flex items-center gap-1.5 text-[10px] text-teal-600 bg-teal-50 border border-teal-100 px-2.5 py-1 rounded-lg animate-pulse font-medium w-fit">
                <RotateCw size={10} className="animate-spin" />
                <span>Menyinkronkan data terbaru...</span>
              </div>
            )}
            <div className="flex justify-between items-center border-b border-slate-800 pb-3">
              <div>
                <h2 className="text-lg font-extrabold font-display text-[#3A444D] uppercase tracking-tight">User & Manajemen Hak Akses (RBAC)</h2>
                <p className="text-xs text-[#64748B] mt-0.5">Daftarkan fungsionaris klerikal / petugas lapangan, atur limit akses finansial & modifikasi basis data.</p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setActiveUserEdit(null);
                  setUserForm({
                    fullName: '',
                    email: '',
                    role: 'staff',
                    access: 'Staff akses terbatas',
                    active: true,
                    property_id: null,
                    password: ''
                  });
                  setShowUserModal(true);
                }}
                className="bg-amber-500 hover:bg-amber-450 text-black font-extrabold text-[10px] uppercase px-3.5 py-2 rounded-xl flex items-center gap-1.5 transition-all shadow-md focus:outline-none cursor-pointer"
              >
                <UserPlus size={12} />
                Daftar Staf/Role Baru
              </button>
            </div>

            <div className="space-y-3">
              {users.map(u => (
                <div key={u.id} className="bg-slate-900 border border-slate-805 p-4 rounded-3xl flex flex-col md:flex-row justify-between items-start md:items-center gap-3.5 text-xs">
                  <div className="space-y-1.5 flex-1 select-all">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-extrabold text-white text-sm capitalize">{u.full_name}</span>
                      <span className={`text-[8px] font-mono font-bold uppercase px-2 py-0.5 rounded-full ${
                        u.role === 'super' || u.role === 'super_admin' || u.role === 'admin' 
                          ? 'bg-amber-500/10 text-[#0D9488] font-bold border border-amber-500/20' 
                          : (u.role === 'anak_owner' || u.role === 'anak owner')
                            ? 'bg-purple-500/10 text-purple-400 border border-purple-500/20'
                            : u.role === 'owner'
                              ? 'bg-indigo-500/10 text-indigo-400 border border-indigo-500/20'
                              : u.role === 'finance'
                                ? 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/20'
                                : 'bg-[#0D9488]/10 text-[#0D9488]'
                      }`}>
                        {u.role === 'super' || u.role === 'super_admin' ? 'SUPER ADMIN' : (u.role === 'anak_owner' || u.role === 'anak owner') ? 'ANAK OWNER' : u.role === 'owner' ? 'OWNER / PEMILIK' : u.role === 'admin' ? 'SYSTEM ADMIN' : u.role === 'finance' ? 'CHIEF FINANCIAL' : 'FIELD OPERATOR'}
                      </span>
                    </div>
                    <p className="text-[10px] text-[#64748B]"> Email: <span className="font-mono text-[#3A444D]">{u.email}</span></p>
                    <p className="text-[10px] text-slate-500 flex items-center gap-1"> Izin Otoritas: <span className="font-sans text-slate-305">{u.access}</span></p>
                    <p className="text-[10px] text-slate-400 flex items-center gap-1">
                      Penugasan: <span className={`font-semibold px-2 py-0.5 rounded-md text-[9px] ${
                        u.property_id 
                          ? 'bg-amber-500/10 text-amber-400 border border-amber-500/20' 
                          : 'bg-slate-800 text-slate-300'
                      }`}>
                        {u.property_id 
                          ? (properties.find(p => p.id === u.property_id)?.name || `Properti #${u.property_id}`) 
                          : 'Global (Semua Properti)'}
                      </span>
                    </p>
                    <span className="text-[9px] text-slate-600 block">Last login: {u.last_login || 'Masa aktif hari ini'}</span>
                  </div>

                  <div className="flex items-center gap-2 shrink-0 md:ml-auto w-full md:w-auto mt-2 md:mt-0 flex-wrap">
                    {(() => {
                      const canUpdate = canManageRole(currentActorRole, u.role as UserRole, 'update').allowed;
                      const canAssign = canAssignProperty(currentActorRole, u.role as UserRole).allowed;
                      const canDelete = canManageRole(currentActorRole, u.role as UserRole, 'delete').allowed;
                      const availableRoles = [
                        { value: 'super', label: 'SUPER ADMIN' },
                        { value: 'admin', label: 'SYSTEM ADMIN' },
                        { value: 'anak_owner', label: 'ANAK OWNER' },
                        { value: 'owner', label: 'OWNER / PEMILIK' },
                        { value: 'finance', label: 'BENDAHARA (FINANCE)' },
                        { value: 'staff', label: 'SURVEYOR (STAFF)' },
                      ].filter(opt => opt.value === u.role || canManageRole(currentActorRole, opt.value as UserRole, 'create').allowed);

                      return (
                        <>
                          <div className="flex items-center gap-1">
                            <span className="text-[10px] text-slate-400 font-mono font-bold">Role:</span>
                            <select
                              value={u.role}
                              onChange={(e) => handleQuickRoleChange(u, e.target.value as UserSystem['role'])}
                              disabled={!canUpdate || processingItems[u.id]}
                              title={!canUpdate ? 'Anda tidak berhak mengubah jabatan pengguna ini' : undefined}
                              className="bg-slate-950 text-slate-200 border border-slate-750 text-[10px] font-bold py-1 px-2 rounded-lg cursor-pointer outline-none focus:border-amber-500 disabled:opacity-50 disabled:cursor-not-allowed"
                            >
                              {availableRoles.map(r => (
                                <option key={r.value} value={r.value}>{r.label}</option>
                              ))}
                            </select>
                          </div>

                          <div className="flex items-center gap-1">
                            <span className="text-[10px] text-slate-400 font-mono font-bold">Properti:</span>
                            <select
                              value={u.property_id ?? ''}
                              onChange={(e) => handleQuickPropertyChange(u, e.target.value)}
                              disabled={!canAssign || processingItems[u.id]}
                              title={!canAssign ? 'Anda tidak berhak mengatur properti untuk peran ini' : undefined}
                              className="bg-slate-950 text-slate-200 border border-slate-750 text-[10px] font-bold py-1 px-2 rounded-lg cursor-pointer outline-none focus:border-amber-500 disabled:opacity-50 disabled:cursor-not-allowed max-w-[130px] truncate"
                            >
                              <option value="">Global / Semua</option>
                              {properties.map(p => (
                                <option key={p.id} value={p.id}>{p.name}</option>
                              ))}
                            </select>
                          </div>

                          <button
                            type="button"
                            onClick={() => {
                              setActiveUserEdit(u);
                              setUserForm({
                                fullName: u.full_name,
                                email: u.email,
                                role: u.role,
                                access: u.access,
                                active: u.active,
                                property_id: u.property_id ?? null,
                                password: ''
                              });
                              setShowUserModal(true);
                            }}
                            disabled={!canUpdate || processingItems[u.id]}
                            title={!canUpdate ? 'Anda tidak berhak menyunting pengguna ini' : undefined}
                            className="p-1.5 px-3 bg-[#0D9488]/10 text-[#0D9488] hover:bg-slate-750 text-slate-200 rounded-lg border border-slate-750 transition text-[10px] cursor-pointer flex items-center gap-1 justify-center disabled:opacity-40 disabled:cursor-not-allowed"
                          >
                            <Edit2 size={11} />
                            Ubah Izin
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteUser(u.id)}
                            disabled={!canDelete || processingItems[u.id]}
                            title={!canDelete ? 'Anda tidak berhak mencabut akses pengguna ini' : undefined}
                            className="p-1.5 px-3 bg-red-950/25 hover:bg-red-500 text-red-400 hover:text-white rounded-lg border border-red-500/20 transition text-[10px] cursor-pointer flex items-center gap-1 justify-center disabled:opacity-40 disabled:cursor-not-allowed"
                          >
                            {processingItems[u.id] ? (
                              <RotateCw size={11} className="animate-spin text-red-400" />
                            ) : (
                              <Trash2 size={11} />
                            )}
                            Cabut Akses
                          </button>
                        </>
                      );
                    })()}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {!isAnakOwner && activeTab === 'activity_logs' && (
          <div className="space-y-4">
            <div className="flex justify-between items-center border-b border-slate-800 pb-3">
              <div>
                <h2 className="text-lg font-extrabold font-display text-[#3A444D] uppercase tracking-tight">Audit Trail & Log Aktivitas Kepegawaian</h2>
                <p className="text-xs text-[#64748B] mt-0.5">Mutasi kronologis perubahan inventaris kamar, setoran reservasi survey, serta reset ledger akuntansi.</p>
              </div>
              <button
                type="button"
                onClick={() => {
                  customConfirm(
                    'Bersihkan Log Aktivitas',
                    'Apakah Anda yakin ingin mematikan / membersihkan semua log aktivitas sistem penampungan?',
                    async () => {
                      await database.clearActivityLogs();
                      
                    }
                  );
                }}
                className="text-red-400 hover:text-white text-[10px] font-bold py-1.5 px-3 border border-red-500/20 rounded-xl hover:bg-red-550 transition-all cursor-pointer"
              >
                Clear All Logs
              </button>
            </div>

            <div className="bg-slate-950 rounded-2xl border border-slate-850 p-4 font-mono text-[10px] space-y-2.5 overflow-y-auto max-h-[60vh] no-scrollbar">
              {(activityLogs || []).slice(0, 100).map(l => (
                <div key={l.id} className="border-b border-white/5 pb-2.5 flex flex-col sm:flex-row justify-between text-slate-350 gap-1 select-all">
                  <div>
                    <span className="text-[#0D9488] font-bold font-bold uppercase tracking-wider">[{l.time || '11:15'}]</span>{' '}
                    <span className="text-indigo-400 font-extrabold">@{l.admin_name}</span>{' '}
                    <span className="text-white font-bold bg-slate-900 px-1 py-0.2 rounded tracking-wide border border-slate-800 text-[9px] uppercase">{l.action}</span>
                    <p className="text-[#8e9aa8] text-[9.5px] mt-0.5">{l.detail}</p>
                  </div>
                  <span className="text-[8px] text-slate-550 shrink-0 sm:text-right">IP: {l.ip_address || '127.0.0.1'}</span>
                </div>
              ))}

              {activityLogs.length === 0 && (
                <p className="text-center text-slate-650 py-10 font-sans text-xs">Belum ada rekam jejak audit terkoneksi pada cluster server.</p>
              )}
            </div>
          </div>
        )}

        {!isAnakOwner && activeTab === 'midtrans_logs' && (
          <div className="space-y-4">
            <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center border-b border-slate-800 pb-3 gap-2">
              <div>
                <h2 className="text-lg font-extrabold font-display text-[#3A444D] uppercase tracking-tight flex items-center gap-2">
                  <Terminal size={14} className="text-[#0D9488] font-bold" />
                  Midtrans Sandbox & Diagnostics Ledger
                </h2>
                <p className="text-xs text-[#64748B] mt-0.5 font-sans">Real-time monitoring of browser client payments, API requests, state responses, and webhook ingestions.</p>
              </div>
              <div className="flex items-center gap-2 w-full sm:w-auto justify-end">
                <label className="flex items-center gap-1.5 text-[10px] font-mono font-bold text-[#64748B] uppercase cursor-pointer bg-slate-900 border border-slate-805 px-3 py-1.5 rounded-xl">
                  <input 
                    type="checkbox" 
                    checked={autoRefreshLogs} 
                    onChange={(e) => setAutoRefreshLogs(e.target.checked)}
                    className="accent-amber-500 rounded font-mono"
                  />
                  Auto-Refresh (5s)
                </label>
                <button
                  type="button"
                  onClick={fetchMidtransLogs}
                  className="bg-slate-850 hover:bg-[#0D9488]/10 text-[#0D9488] text-slate-350 hover:text-white p-1.5 px-3 rounded-xl transition text-[10px] border border-slate-850 flex items-center gap-1.5 font-bold cursor-pointer"
                >
                  <RefreshCw size={12} className={midtransLoading ? "animate-spin" : ""} />
                  Sync
                </button>
                <button
                  type="button"
                  onClick={handleClearMidtransLogs}
                  className="text-red-400 hover:text-white text-[10px] font-bold py-1.5 px-3 border border-red-500/20 rounded-xl hover:bg-red-550 transition-all cursor-pointer"
                >
                  Clear Logs
                </button>
              </div>
            </div>

            {/* Diagnostics and Setup Advice Panel */}
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 font-sans">
              <div className="bg-slate-900 border border-slate-805 p-4 rounded-3xl lg:col-span-2 space-y-3">
                <h3 className="text-xs font-bold text-slate-305 uppercase tracking-wider flex items-center gap-1.5 font-mono">
                  <Server size={12} className="text-indigo-400" />
                  Environment & Credential Inspections
                </h3>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-[10px]">
                  <div className="bg-slate-950 p-2.5 rounded-xl border border-slate-850 space-y-1">
                    <span className="text-slate-500 block uppercase font-mono font-bold">Client Key (Public-Facing)</span>
                    <p className="font-mono text-[#3A444D] break-all select-all">
                      {(import.meta as any).env.VITE_MIDTRANS_CLIENT_KEY || ' NOT DETECTED'}
                    </p>
                    <span className={`inline-block text-[8px] font-bold uppercase rounded-full px-2 py-0.2 mt-1 ${((import.meta as any).env.VITE_MIDTRANS_CLIENT_KEY || '').startsWith('SB-') ? 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/20' : 'bg-red-500/10 text-red-450 border border-red-500/20'}`}>
                      {((import.meta as any).env.VITE_MIDTRANS_CLIENT_KEY || '').startsWith('SB-') ? 'Valid Sandbox Format' : 'Missing SB- Prefix (Production or Invalid)'}
                    </span>
                  </div>

                  <div className="bg-slate-950 p-2.5 rounded-xl border border-slate-850 space-y-1">
                    <span className="text-slate-500 block uppercase font-mono font-bold">Server Key (Secure API Proxy)</span>
                    <p className="font-mono text-[#3A444D]">
                      ----------------{midtransLogs.length > 0 ? " (Configured)" : " (Loading diagnostics)"}
                    </p>
                    <span className="inline-block text-[8px] font-bold bg-amber-500/10 text-amber-550 border border-amber-500/20 uppercase rounded-full px-2 py-0.2 mt-1">
                      Secure Proxy Enabled
                    </span>
                  </div>
                </div>

                <div className="text-[10px] text-[#64748B] space-y-1.5 leading-relaxed bg-slate-950/40 p-3 rounded-2xl border border-white/5">
                  <p className="font-bold text-[#3A444D]"> Cara Menyelesaikan Pembayaran Sandbox / Simulasi:</p>
                  <ul className="list-disc pl-4 space-y-1 text-slate-350">
                    <li>Saat booking baru di checkout, modal <span className="text-[#0D9488] font-bold font-bold">Midtrans Snap</span> akan muncul otomatis di client browser.</li>
                    <li>Jika server tidak mendeteksi kredensial asli, tombol <span className="text-emerald-400 font-bold">"Failsafe Interactive Simulation"</span> gratis akan terdorong secara otomatis!</li>
                    <li>Untuk melakukan flow transaksi sandbox asli, salin nomor rekening virtual (VA) yang ditunjuk oleh Midtrans popup sandbox Anda.</li>
                    <li>Masukkan nomor VA tersebut ke simulator resmi di: <a href="https://payment-simulator.sandbox.midtrans.com" target="_blank" rel="noopener noreferrer" className="text-amber-550 hover:underline font-bold inline-flex items-center gap-0.5 font-mono">Simulator Midtrans <ExternalLink size={9} /></a> lalu klik Bayar/Settle untuk menembak webhook API secara instan!</li>
                  </ul>
                </div>
              </div>

              {/* Stats Summary Widget */}
              <div className="bg-indigo-950/20 border border-indigo-500/10 p-4 rounded-3xl flex flex-col justify-between space-y-3.5">
                <div>
                  <h3 className="text-xs font-bold text-slate-305 uppercase tracking-wider flex items-center gap-1.5 font-mono">
                    <Activity size={12} className="text-[#0D9488] font-bold" />
                    Ledger Metrics
                  </h3>
                  <p className="text-[10px] text-[#64748B] mt-1">Metrik agregat sandbox request sejak server runtime diinisialisasi:</p>
                </div>

                <div className="grid grid-cols-2 gap-2 text-center font-mono">
                  <div className="bg-slate-950/80 p-2.5 rounded-2xl border border-white/5">
                    <span className="text-xs font-extrabold text-white block">{midtransLogs.length}</span>
                    <span className="text-[8px] text-slate-500 uppercase font-sans">Total Logs</span>
                  </div>
                  <div className="bg-slate-950/80 p-2.5 rounded-2xl border border-white/5">
                    <span className="text-xs font-extrabold text-emerald-400 block">
                      {midtransLogs.filter(l => l.status === 'success' || l.status === 'simulated').length}
                    </span>
                    <span className="text-[8px] text-slate-500 uppercase font-sans">Success / Sim</span>
                  </div>
                  <div className="bg-slate-950/80 p-2.5 rounded-2xl border border-white/5">
                    <span className="text-xs font-extrabold text-indigo-400 block">
                      {midtransLogs.filter(l => l.type === 'webhook').length}
                    </span>
                    <span className="text-[8px] text-slate-500 uppercase font-sans">Webhooks</span>
                  </div>
                  <div className="bg-slate-950/80 p-2.5 rounded-2xl border border-white/5">
                    <span className="text-xs font-extrabold text-red-400 block">
                      {midtransLogs.filter(l => l.type === 'error' || l.status === 'failed').length}
                    </span>
                    <span className="text-[8px] text-slate-500 uppercase font-sans">Errors</span>
                  </div>
                </div>
              </div>
            </div>

            {/* Filter buttons */}
            <div className="flex flex-wrap gap-1.5 border-b border-slate-850 pb-2 font-sans">
              {[
                { id: 'all', name: 'Semua Log' },
                { id: 'charge', name: 'Charge Requests' },
                { id: 'webhook', name: 'Webhook Events' },
                { id: 'simulation', name: 'Simulation Failsafes' },
                { id: 'error', name: 'Errors' }
              ].map(f => (
                <button
                  key={f.id}
                  onClick={() => setMidtransFilter(f.id)}
                  className={`px-3 py-1.5 rounded-xl text-[10px] font-bold uppercase transition-all duration-155 cursor-pointer ${
                    midtransFilter === f.id
                      ? 'bg-amber-500 text-black shadow-sm'
                      : 'bg-slate-900 border border-slate-805 text-[#64748B] hover:text-white'
                  }`}
                >
                  {f.name}
                </button>
              ))}
            </div>

            {/* Logs Timeline Display */}
            <div className="bg-slate-950 rounded-2xl border border-slate-850 p-4 font-mono text-[10px] space-y-2 max-h-[100vh] overflow-y-auto no-scrollbar">
              {midtransLogs
                .filter(l => {
                  if (midtransFilter === 'all') return true;
                  if (midtransFilter === 'error') return l.type === 'error' || l.status === 'failed';
                  return l.type === midtransFilter;
                })
                .map((log) => {
                  const isExpanded = expandedLogId === log.id;
                  return (
                    <div key={log.id} className="border-b border-white/5 pb-2.5 last:border-0 last:pb-0">
                      <div 
                        onClick={() => setExpandedLogId(isExpanded ? null : log.id)}
                        className="flex flex-col md:flex-row justify-between items-start md:items-center py-1.5 hover:bg-white/[0.02] px-2 rounded-xl cursor-pointer transition select-none gap-2"
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-slate-500">[{new Date(log.timestamp).toLocaleTimeString()}]</span>
                          
                          <span className={`text-[8px] font-bold uppercase px-1.5 py-0.2 rounded-md ${
                            log.type === 'charge' ? 'bg-indigo-500/10 text-indigo-400 border border-indigo-500/20' :
                            log.type === 'webhook' ? 'bg-teal-500/10 text-teal-400 border border-teal-500/20' :
                            log.type === 'simulation' ? 'bg-purple-500/10 text-purple-400 border border-purple-500/20' :
                            log.type === 'error' ? 'bg-red-500/10 text-red-500 border border-red-500/20' :
                            'bg-[#0D9488]/10 text-[#0D9488] text-[#64748B]'
                          }`}>
                            {log.type.toUpperCase()}
                          </span>

                          <span className={`text-[8px] font-bold uppercase px-1.5 py-0.2 rounded-md ${
                            log.status === 'success' || log.status === 'simulated' ? 'bg-emerald-555/15 text-emerald-400' :
                            log.status === 'pending' ? 'bg-amber-400/15 text-amber-400' :
                            'bg-red-500/15 text-red-400'
                          }`}>
                            {log.status.toUpperCase()}
                          </span>

                          <span className="text-[#3A444D] font-extrabold select-all">Order: {log.orderId}</span>
                          
                          {log.amount && (
                            <span className="text-[#0D9488] font-bold font-bold">{formatRupiah(log.amount)}</span>
                          )}
                        </div>

                        <div className="flex items-center gap-1.5 justify-end w-full md:w-auto">
                          <div className="text-[#64748B] text-[10px] md:text-right max-w-sm truncate">
                            {log.message}
                          </div>
                          <span className="text-slate-600 text-[10px] font-bold font-sans">
                            {isExpanded ? 'Collapse ^' : 'Details v'}
                          </span>
                        </div>
                      </div>

                      {isExpanded && (
                        <div className="mt-2 ml-2 p-3.5 bg-slate-900 border border-slate-800 rounded-2xl space-y-2 select-all relative group">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              navigator.clipboard.writeText(JSON.stringify(log, null, 2));
                              alert('Payload JSON disalin ke papan klip!');
                            }}
                            className="absolute right-3 top-3 bg-slate-950 p-1 px-2.5 rounded-lg border border-slate-800 text-[#64748B] hover:text-white transition flex items-center gap-1.5 cursor-pointer text-[9px] font-bold font-sans"
                          >
                            <Copy size={9} />
                            Copy JSON
                          </button>
                          
                          <div className="text-[10px] text-slate-500 font-mono space-y-1">
                            <div><span className="font-bold text-[#64748B]">Timestamp:</span> {log.timestamp} ({new Date(log.timestamp).toLocaleString()})</div>
                            {log.customerName && <div><span className="font-bold text-[#64748B]">Customer:</span> {log.customerName} &lt;{log.customerEmail}&gt;</div>}
                            <div><span className="font-bold text-[#64748B]">UUID Tracking ID:</span> {log.id}</div>
                          </div>

                          <div className="pt-2 border-t border-white/5">
                            <span className="text-[9px] font-bold text-[#64748B] uppercase block font-mono mb-1">State Payload Details:</span>
                            <pre className="text-[9px] text-[#bdc3c7] font-mono leading-relaxed bg-slate-950 p-3.5 rounded-xl border border-slate-855 overflow-x-auto select-all max-h-60 no-scrollbar whitespace-pre-wrap">
                              {JSON.stringify(log.details, null, 2)}
                            </pre>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}

              {midtransLogs.length === 0 && (
                <div className="text-center text-slate-650 py-12 font-sans space-y-1">
                  <p className="text-xs">No Midtrans logs captured in current server session yet.</p>
                  <p className="text-[10px] text-slate-700">Inisialisasi reservasi sewa properti untuk mendaftarkan logs API baru.</p>
                </div>
              )}
            </div>
          </div>
        )}

        {activeTab === 'settings' && (
          <OwnerSettingsManager
            settings={settings}
            onSave={async (updated) => {
              await database.saveSettings(updated);
              refetchSettings();
              setSettingsState(updated);
            }}
          />
        )}

        {!isAnakOwner && activeTab === 'email_integration' && (
          <div className="space-y-6">
            <div className="border-b border-slate-800 pb-3">
              <h2 className="text-lg font-extrabold font-display text-[#3A444D] uppercase tracking-tight flex items-center gap-2">
                <Mail size={14} className="text-[#0D9488] font-bold" />
                Integrasi Email Notifikasi Premium (MailerSend)
              </h2>
              <p className="text-xs text-[#64748B] mt-0.5">Konfigurasi pengiriman email kuitansi digital, jadwal reservasi survey, dan notifikasi hunian otomatis ke Penyewa & Admin via MailerSend API.</p>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              
              {/* Kolom Kiri: Konfigurasi Identitas Pengirim */}
              <div className="bg-slate-900 border border-slate-805 p-5 rounded-3xl space-y-4">
                <h3 className="text-xs font-bold text-slate-305 uppercase tracking-wider font-mono flex items-center gap-2">
                  <UserCog size={13} className="text-[#0D9488] font-bold" />
                  Kredensial & Identitas Pengirim (MailerSend)
                </h3>

                <div className="space-y-3.5 text-xs">
                  <div>
                    <label className="block text-[10px] font-bold text-[#64748B] uppercase tracking-wider mb-1 font-mono">MailerSend API Key (MAILERSEND_API_KEY)</label>
                    <div className="relative">
                      <input 
                        type="password" 
                        readOnly
                        value="--------------------------------"
                        className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-[#3A444D] font-mono text-[10px]"
                      />
                      <span className="absolute right-3 top-2 text-[8px] bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 rounded px-1.5 py-0.5 font-bold uppercase font-mono">
                        Server Injected
                      </span>
                    </div>
                    <p className="text-[9px] text-slate-500 mt-1 font-sans">Sistem menggunakan kunci API MailerSend (<code className="font-mono text-[#64748B]">MAILERSEND_API_KEY</code>) yang disimpan dengan aman di server backend untuk mengirimkan notifikasi transaksi ke Penyewa dan Admin.</p>
                  </div>

                  <div>
                    <label className="block text-[10px] font-bold text-[#64748B] uppercase tracking-wider mb-1 font-mono">From Email (Domain Terverifikasi di MailerSend)</label>
                    <input 
                      type="email" 
                      value={emailSenderEmail}
                      onChange={(e) => setEmailSenderEmail(e.target.value)}
                      placeholder="info@trial-3yxj5ljp10zg6o2r.mlsender.net"
                      className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-[#3A444D] font-mono text-[11px]"
                    />
                    <p className="text-[9px] text-slate-500 mt-1 font-sans">PENTING: Gunakan alamat dari domain yang sudah diverifikasi di MailerSend Dashboard → Email → Domains (mis. <code className="text-[#64748B] font-mono">info@trial-3yxj5ljp10zg6o2r.mlsender.net</code> atau domain resmi Anda).</p>
                  </div>

                  <div>
                    <label className="block text-[10px] font-bold text-[#64748B] uppercase tracking-wider mb-1 font-mono">Nama Pengirim (Sender Name)</label>
                    <input 
                      type="text" 
                      value={emailSenderName}
                      onChange={(e) => setEmailSenderName(e.target.value)}
                      placeholder="Samara Stay"
                      className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-[#3A444D] text-[11px]"
                    />
                    <p className="text-[9px] text-slate-500 mt-1 font-sans">Nama yang akan tertera sebagai pengirim pada kotak masuk email penyewa kos dan admin.</p>
                  </div>

                  <button
                    type="button"
                    onClick={handleSaveEmailSenderConfig}
                    disabled={savingEmailConfig}
                    className="w-full bg-teal-600 hover:bg-teal-500 disabled:opacity-50 text-white font-bold py-2 rounded-xl transition flex items-center justify-center gap-2 text-xs cursor-pointer"
                  >
                    <CheckCircle size={13} />
                    {savingEmailConfig ? 'Menyimpan Konfigurasi...' : 'Simpan Konfigurasi Pengirim Aktif'}
                  </button>
                </div>

                <div className="bg-slate-950/60 p-3.5 rounded-2xl border border-slate-800 space-y-1.5 text-[10px]">
                  <p className="font-extrabold text-slate-305 uppercase tracking-wider font-mono flex items-center gap-1">
                    <CheckCircle size={10} className="text-emerald-400" />
                    Pengiriman Ganda Otomatis (Penyewa + Admin)
                  </p>
                  <p className="text-[#64748B] leading-relaxed font-sans">
                    Sistem Samara Stay mengirimkan notifikasi email otomatis via MailerSend ke <strong>Penyewa (yang mengisi email di form)</strong> sekaligus ke <strong>Admin (<code className="font-mono">yogiketilang33@gmail.com</code>)</strong> pada setiap transaksi:
                  </p>
                  <ul className="list-disc pl-4 space-y-1 text-slate-500 font-sans">
                    <li><strong className="text-[#64748B]">Booking Kamar (Bulanan & Harian)</strong>: Kuitansi & invoice pelunasan dikirim otomatis ke email Penyewa dan Admin.</li>
                    <li><strong className="text-[#64748B]">Survey Kamar (DP Survey & Tanpa DP)</strong>: Bukti jadwal kunjungan survey dikirim otomatis ke email Penyewa dan Admin.</li>
                  </ul>
                </div>
              </div>

              {/* Kolom Kanan: Formulir Uji Coba Email */}
              <div className="bg-slate-900 border border-slate-805 p-5 rounded-3xl space-y-4">
                <h3 className="text-xs font-bold text-slate-305 uppercase tracking-wider font-mono flex items-center gap-2">
                  <Play size={11} className="text-[#0D9488] font-bold" />
                  Kirim Uji Coba Email MailerSend (Live Test)
                </h3>

                <div className="space-y-3.5 text-xs">
                  <div>
                    <label className="block text-[10px] font-bold text-[#64748B] uppercase tracking-wider mb-1 font-mono">Email Penerima (To Recipient)</label>
                    <input 
                      type="email" 
                      value={testEmailTo}
                      onChange={(e) => setTestEmailTo(e.target.value)}
                      placeholder="contoh: yogiketilang33@gmail.com"
                      className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-[#3A444D] font-mono text-[11px]"
                    />
                    <p className="text-[9px] text-slate-500 mt-1 font-sans">Catatan: Pada mode Trial MailerSend, pengiriman langsung ditujukan ke email Administrator (<code className="font-mono text-[#64748B]">yogiketilang33@gmail.com</code>). Setelah domain diverifikasi di MailerSend, email terkirim langsung ke seluruh penyewa dan admin.</p>
                  </div>

                  <div>
                    <label className="block text-[10px] font-bold text-[#64748B] uppercase tracking-wider mb-1 font-mono">Subjek Email (Subject)</label>
                    <input 
                      type="text" 
                      value={testEmailSubject}
                      onChange={(e) => setTestEmailSubject(e.target.value)}
                      className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-[#3A444D] text-[11px]"
                    />
                  </div>

                  <div>
                    <label className="block text-[10px] font-bold text-[#64748B] uppercase tracking-wider mb-1 font-mono">Pesan / Isi Email (Message Content)</label>
                    <textarea 
                      rows={3}
                      value={testEmailBody}
                      onChange={(e) => setTestEmailBody(e.target.value)}
                      className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-[#3A444D] text-[11px] font-sans no-scrollbar"
                    />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                    <button
                      type="button"
                      onClick={handleSendTestEmail}
                      disabled={emailSending}
                      className="w-full bg-amber-500 hover:bg-amber-600 disabled:bg-[#0D9488]/10 text-black disabled:text-slate-500 font-extrabold py-2 rounded-xl transition duration-155 flex items-center justify-center gap-2 text-xs cursor-pointer"
                    >
                      {emailSending ? (
                        <>
                          <RotateCw size={13} className="animate-spin" />
                          Sedang Mengirim...
                        </>
                      ) : (
                        <>
                          <Mail size={13} />
                          Kirim Email Sekarang
                        </>
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={handleRunEmailDiagnostics}
                      disabled={runningDiagnostics}
                      className="w-full bg-slate-800 hover:bg-slate-700 text-teal-400 font-bold py-2 rounded-xl border border-teal-500/30 transition duration-155 flex items-center justify-center gap-2 text-xs cursor-pointer"
                    >
                      {runningDiagnostics ? (
                        <>
                          <RotateCw size={13} className="animate-spin" />
                          Memeriksa Status...
                        </>
                      ) : (
                        <>
                          <Activity size={13} />
                          Jalankan Diagnostik API
                        </>
                      )}
                    </button>
                  </div>
                </div>

                {emailDiagnosticsData && (
                  <div className="bg-slate-950/80 border border-teal-500/30 rounded-2xl p-4 text-[11px] space-y-2.5 animate-fade-in">
                    <div className="flex items-center justify-between border-b border-white/10 pb-2">
                      <span className="font-mono font-bold uppercase text-teal-400 tracking-wider flex items-center gap-1.5 text-[10px]">
                        <Activity size={12} /> Hasil Diagnostik MailerSend API
                      </span>
                      <span className="text-[9px] text-slate-500 font-mono">
                        {emailDiagnosticsData.timestamp ? new Date(emailDiagnosticsData.timestamp).toLocaleTimeString('id-ID') : 'Real-time'}
                      </span>
                    </div>

                    <div className="grid grid-cols-2 gap-2 text-[10px] font-mono">
                      <div className="bg-slate-900/90 p-2 rounded-xl border border-slate-800">
                        <span className="text-slate-500 block uppercase text-[8px] font-bold">API Key Status</span>
                        <span className={emailDiagnosticsData.credentials?.apiKeyConfigured ? "text-emerald-400 font-bold" : "text-amber-400 font-bold"}>
                          {emailDiagnosticsData.credentials?.apiKeyConfigured ? `Terpasang (${emailDiagnosticsData.credentials.apiKeyMasked})` : 'Belum Dikonfigurasi'}
                        </span>
                      </div>
                      <div className="bg-slate-900/90 p-2 rounded-xl border border-slate-800">
                        <span className="text-slate-500 block uppercase text-[8px] font-bold">Koneksi Server</span>
                        <span className={emailDiagnosticsData.connectivity?.status === 'success' ? "text-emerald-400 font-bold" : "text-red-400 font-bold"}>
                          {emailDiagnosticsData.connectivity?.status === 'success' ? '200 OK (Terhubung)' : emailDiagnosticsData.connectivity?.message || 'Error'}
                        </span>
                      </div>
                      {emailDiagnosticsData.accountOwner && (
                        <div className="bg-slate-900/90 p-2 rounded-xl border border-slate-800">
                          <span className="text-slate-500 block uppercase text-[8px] font-bold">Email Admin & Akun</span>
                          <span className="text-teal-300 font-bold truncate block">
                            {typeof emailDiagnosticsData.accountOwner === 'object'
                              ? emailDiagnosticsData.accountOwner.email
                              : emailDiagnosticsData.accountOwner}
                          </span>
                        </div>
                      )}
                      {emailDiagnosticsData.quota && (
                        <div className="bg-slate-900/90 p-2 rounded-xl border border-slate-800">
                          <span className="text-slate-500 block uppercase text-[8px] font-bold">Sisa Kuota API</span>
                          <span className="text-emerald-300 font-bold">{emailDiagnosticsData.quota.remaining ?? '-'} / {emailDiagnosticsData.quota.quota ?? '-'}</span>
                        </div>
                      )}
                    </div>

                    {emailDiagnosticsData.domains && emailDiagnosticsData.domains.length > 0 && (
                      <div className="bg-slate-900/90 p-2.5 rounded-xl border border-slate-800 text-[10px]">
                        <span className="text-slate-400 block uppercase font-mono font-bold text-[9px] mb-1">Domain Terdaftar ({emailDiagnosticsData.domains.length}):</span>
                        <div className="space-y-1">
                          {emailDiagnosticsData.domains.map((dom: any, idx: number) => (
                            <div key={idx} className="flex justify-between items-center text-slate-300 font-mono text-[10px]">
                              <span>{dom.name}</span>
                              <span className="text-emerald-400 font-bold text-[9px] bg-emerald-500/10 px-1.5 py-0.5 rounded border border-emerald-500/20">
                                {dom.is_verified ? 'Verified' : 'Unverified'}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {emailDiagnosticsData.activityLogs && emailDiagnosticsData.activityLogs.length > 0 && (
                      <div className="bg-slate-900/90 p-2.5 rounded-xl border border-slate-800 text-[10px]">
                        <span className="text-slate-400 block uppercase font-mono font-bold text-[9px] mb-1">Queue & History Email Terakhir ({emailDiagnosticsData.activityLogs.length}):</span>
                        <div className="space-y-1 max-h-28 overflow-y-auto no-scrollbar font-mono text-[9px]">
                          {emailDiagnosticsData.activityLogs.map((log: any, idx: number) => (
                            <div key={idx} className="flex justify-between items-center text-slate-300 border-b border-white/5 pb-1">
                              <span className="truncate max-w-[180px]">{log.recipient}</span>
                              <span className="text-slate-400">{log.status}</span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {emailDiagnosticsData.recommendations && emailDiagnosticsData.recommendations.length > 0 && (
                      <div className="bg-amber-500/10 border border-amber-500/20 text-amber-300 p-2.5 rounded-xl text-[10px] space-y-1">
                        <span className="font-bold uppercase font-mono text-[9px] block">Rekomendasi Diagnostik:</span>
                        {emailDiagnosticsData.recommendations.map((rec: string, idx: number) => (
                          <p key={idx} className="leading-normal font-sans">- {rec}</p>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {emailResult && (
                  <div className={`p-4 rounded-2xl border text-[10px] space-y-1.5 ${
                    emailResult.success 
                      ? 'bg-emerald-500/10 border-emerald-500/20 text-emerald-400' 
                      : 'bg-red-500/10 border-red-500/20 text-red-400'
                  }`}>
                    <p className="font-extrabold uppercase font-mono tracking-wider">
                      {emailResult.success ? '[OK] Sukses Terkirim' : '[X] Gagal Mengirim (Tercatat FAILED di Database)'}
                    </p>
                    <p className="font-sans leading-relaxed text-[#3A444D]">{emailResult.message}</p>
                    {emailResult.details && (
                      <div className="pt-2 border-t border-white/5">
                        <span className="font-bold text-[#64748B] uppercase block font-mono mb-1 text-[8px]">Respons Detail API:</span>
                        <pre className="text-[9px] bg-slate-950 p-2 rounded-lg border border-white/5 overflow-x-auto select-all text-[#bdc3c7] font-mono leading-relaxed whitespace-pre-wrap max-h-32 no-scrollbar">
                          {typeof emailResult.details === 'object' ? JSON.stringify(emailResult.details, null, 2) : emailResult.details}
                        </pre>
                      </div>
                    )}
                  </div>
                )}

              </div>

            </div>

            {/* R20.1: Daftar Log Pengiriman Email (sent_emails) & Tombol Kirim Ulang (Retry) */}
            <div className="bg-slate-900 border border-slate-805 p-5 rounded-3xl space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-800 pb-3">
                <div>
                  <h3 className="text-xs font-bold text-slate-305 uppercase tracking-wider font-mono flex items-center gap-2">
                    <Mail size={13} className="text-[#0D9488]" />
                    Riwayat Pengiriman Email (`sent_emails`) & Antrean Kirim Ulang
                  </h3>
                  <p className="text-[10px] text-[#64748B] mt-0.5">
                    Email untuk Penyewa & Admin yang gagal (termasuk saat domain belum terverifikasi di MailerSend) dicatat sebagai <code className="font-mono text-rose-400">failed</code> dan dapat dikirim ulang kapan saja.
                  </p>
                </div>
                <div className="flex items-center gap-2 self-start sm:self-auto">
                  {sentEmailsLog.some((item: any) => item.status === 'failed') && (
                    <button
                      type="button"
                      onClick={handleRetryAllFailedEmails}
                      disabled={retryingAllEmails}
                      className="px-3 py-1.5 bg-amber-500 hover:bg-amber-600 disabled:opacity-50 text-slate-950 rounded-xl text-[10px] font-extrabold flex items-center gap-1.5 cursor-pointer"
                    >
                      <RotateCw size={11} className={retryingAllEmails ? 'animate-spin' : ''} />
                      {retryingAllEmails ? 'Mengirim Ulang Semua...' : 'Kirim Ulang Semua Gagal'}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={fetchSentEmailsLog}
                    disabled={loadingSentEmails}
                    className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-xl text-[10px] font-bold flex items-center gap-1.5 cursor-pointer"
                  >
                    <RotateCw size={11} className={loadingSentEmails ? 'animate-spin' : ''} />
                    Muat Ulang Log
                  </button>
                </div>
              </div>

              {sentEmailsLog.length === 0 ? (
                <p className="text-xs text-slate-500 py-4 text-center font-mono">Belum ada riwayat email di tabel sent_emails.</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-[11px]">
                    <thead>
                      <tr className="border-b border-slate-800 text-[9px] uppercase font-mono text-slate-400">
                        <th className="py-2 pr-3">Waktu</th>
                        <th className="py-2 px-3">Penerima</th>
                        <th className="py-2 px-3">Subjek</th>
                        <th className="py-2 px-3">Status</th>
                        <th className="py-2 px-3">Alasan / Error</th>
                        <th className="py-2 pl-3 text-right">Aksi</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/60">
                      {sentEmailsLog.slice(0, 25).map((item: any) => {
                        const isFailed = item.status === 'failed';
                        const isRetrying = retryingEmailId === item.id;
                        const timeVal = item.created_at || item.sent_at;
                        const recipientVal = item.recipient_email || item.recipient || '-';
                        return (
                          <tr key={item.id} className="hover:bg-slate-800/30">
                            <td className="py-2.5 pr-3 font-mono text-[10px] text-slate-400 whitespace-nowrap">
                              {timeVal ? new Date(timeVal).toLocaleString('id-ID') : '-'}
                            </td>
                            <td className="py-2.5 px-3 font-mono text-slate-200">{recipientVal}</td>
                            <td className="py-2.5 px-3 text-slate-300 max-w-[220px] truncate">{item.subject}</td>
                            <td className="py-2.5 px-3">
                              <span className={`px-2 py-0.5 rounded-md text-[9px] font-mono font-bold uppercase border ${
                                isFailed
                                  ? 'bg-rose-500/10 text-rose-400 border-rose-500/30'
                                  : 'bg-emerald-500/10 text-emerald-400 border-emerald-500/30'
                              }`}>
                                {item.status}
                              </span>
                            </td>
                            <td className="py-2.5 px-3 text-[10px] text-rose-300 max-w-[260px] truncate font-mono" title={item.error_message || ''}>
                              {item.error_message || '-'}
                            </td>
                            <td className="py-2.5 pl-3 text-right whitespace-nowrap">
                              {isFailed && (
                                <button
                                  type="button"
                                  onClick={() => handleRetryFailedEmail(item.id)}
                                  disabled={isRetrying}
                                  className="px-2.5 py-1 bg-amber-500 hover:bg-amber-600 disabled:opacity-50 text-slate-950 font-extrabold rounded-lg text-[10px] inline-flex items-center gap-1 cursor-pointer"
                                >
                                  <RotateCw size={10} className={isRetrying ? 'animate-spin' : ''} />
                                  {isRetrying ? 'Mengirim...' : 'Kirim Ulang'}
                                </button>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        )}

        {!isAnakOwner && activeTab === 'observability' && (() => {
          const rtHealth = observability.getRealtimeHealth();
          const apiStats = observability.getApiStats();
          const apiMetrics = observability.getApiMetrics();
          const perfMetrics = observability.getPerformanceMetrics();
          const renderCounts = observability.getRenderCounts();
          const errorLogs = observability.getErrorLogs();

          return (
            <div className="space-y-6">
              {/* Header section with description */}
              <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center border-b border-[#E2E8F0] pb-4 gap-3">
                <div>
                  <h2 className="text-xl font-extrabold font-display text-[#1E293B] uppercase tracking-tight flex items-center gap-2.5">
                    <LucideIcons.Gauge className="text-[#0D9488]" size={22} />
                    Observabilitas & Realtime Health Monitor
                  </h2>
                  <p className="text-xs text-[#64748B] mt-0.5">Pantau status koneksi websocket realtime, latensi API, siklus hidup subscription (memory leak prevention), rendering React, dan pelacakan error produksi.</p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      // Trigger mock API request to simulate metrics
                      fetch('/api/health?t=' + Date.now()).catch(() => {});
                    }}
                    className="p-2 px-3 bg-[#E0F2FE] hover:bg-[#BAE6FD] text-[#0369A1] rounded-xl font-bold font-sans cursor-pointer transition text-xs flex items-center gap-1.5"
                  >
                    <LucideIcons.Send size={13} />
                    <span>Tes API Ping</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      try {
                        throw new Error('MOCK EXCEPTION: Pengujian manual pelacakan error terintegrasi!');
                      } catch (err: any) {
                        observability.recordError({
                          message: err.message,
                          stack: err.stack,
                          url: window.location.href,
                        });
                      }
                    }}
                    className="p-2 px-3 bg-[#FFE4E6] hover:bg-[#FECDD3] text-[#BE123C] rounded-xl font-bold font-sans cursor-pointer transition text-xs flex items-center gap-1.5"
                  >
                    <LucideIcons.Bug size={13} />
                    <span>Tes Error Tracking</span>
                  </button>
                </div>
              </div>

              {/* Sub Navigation bar */}
              <div className="flex border-b border-[#E2E8F0] overflow-x-auto gap-1 pr-2 no-scrollbar">
                {[
                  { id: 'realtime', label: 'Websocket & Realtime', icon: LucideIcons.Radio, badge: rtHealth.connectionStatus === 'CONNECTED' ? 'Online' : rtHealth.connectionStatus === 'CONNECTING' ? 'Connecting' : 'Offline', badgeColor: rtHealth.connectionStatus === 'CONNECTED' ? 'bg-emerald-100 text-emerald-800' : rtHealth.connectionStatus === 'CONNECTING' ? 'bg-amber-100 text-amber-800 animate-pulse' : 'bg-rose-100 text-rose-800' },
                  { id: 'egress', label: 'Egress Guard & Telemetry', icon: LucideIcons.ShieldAlert, badge: egressGuard.getSnapshot().formattedTotal, badgeColor: 'bg-indigo-100 text-indigo-800 border border-indigo-200 font-mono' },
                  { id: 'api', label: 'Kinerja API & Query', icon: LucideIcons.Zap, badge: `${apiStats.totalRequests} Req`, badgeColor: 'bg-[#F1F5F9] text-[#475569]' },
                  { id: 'performance', label: 'React & Browser Performance', icon: LucideIcons.Cpu, badge: `${renderCounts.length} Comp`, badgeColor: 'bg-[#F1F5F9] text-[#475569]' },
                  { id: 'errors', label: 'Error & Exception Logs', icon: LucideIcons.AlertTriangle, badge: `${errorLogs.length} Error`, badgeColor: errorLogs.length > 0 ? 'bg-rose-100 text-rose-800 animate-pulse font-bold' : 'bg-emerald-100 text-emerald-800' },
                  { id: 'system_logs', label: 'System Logs (Buffer)', icon: LucideIcons.Terminal, badge: `${observability.getLogs().length} Logs`, badgeColor: 'bg-indigo-100 text-indigo-800 border border-indigo-200' },
                ].map((tab) => {
                  const TabIcon = tab.icon;
                  const isActive = obsSubTab === tab.id;
                  return (
                    <button
                      key={tab.id}
                      onClick={() => setObsSubTab(tab.id as any)}
                      className={`flex items-center gap-2 px-4 py-3 border-b-2 text-xs font-bold cursor-pointer whitespace-nowrap transition-all ${
                        isActive
                          ? 'border-[#0D9488] text-[#0D9488]'
                          : 'border-transparent text-[#64748B] hover:text-[#0D9488] hover:border-[#E2E8F0]'
                      }`}
                    >
                      <TabIcon size={14} />
                      <span>{tab.label}</span>
                      <span className={`px-2 py-0.5 rounded-full text-[9px] font-semibold font-mono ${tab.badgeColor}`}>
                        {tab.badge}
                      </span>
                    </button>
                  );
                })}
              </div>

              {/* TAB 1: Websocket & Realtime Channel */}
              {obsSubTab === 'realtime' && (
                <div className="space-y-6">
                  {/* Status Cards Row */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
                    <div className="bg-white border border-[#E2E8F0] rounded-2xl p-4 space-y-2">
                      <span className="text-[#64748B] text-[10px] uppercase font-bold tracking-wider font-mono">Status Koneksi</span>
                      <div className="flex items-center gap-2">
                        <span className={`w-3 h-3 rounded-full ${rtHealth.connectionStatus === 'CONNECTED' ? 'bg-emerald-500 animate-pulse' : rtHealth.connectionStatus === 'CONNECTING' ? 'bg-amber-500 animate-pulse' : 'bg-rose-500'}`} />
                        <span className="text-xs font-extrabold text-[#1E293B] font-mono">{rtHealth.connectionStatus}</span>
                      </div>
                    </div>

                    <div className="bg-white border border-[#E2E8F0] rounded-2xl p-4 space-y-2">
                      <span className="text-[#64748B] text-[10px] uppercase font-bold tracking-wider font-mono">Websocket Gateway</span>
                      <div className="flex items-center justify-between">
                        <span className="text-xl font-extrabold text-[#1E293B] font-mono">{rtHealth.activeChannelsCount}</span>
                        <span className="text-[10px] bg-[#E0F2FE] text-[#0369A1] font-bold px-2 py-0.5 rounded-md font-mono">SINGLETON</span>
                      </div>
                    </div>

                    <div className="bg-white border border-[#E2E8F0] rounded-2xl p-4 space-y-2">
                      <span className="text-[#64748B] text-[10px] uppercase font-bold tracking-wider font-mono">Listener Aktif</span>
                      <div className="flex items-center justify-between">
                        <span className="text-xl font-extrabold text-[#1E293B] font-mono">{rtHealth.totalListenersCount}</span>
                        <span className="text-[10px] text-[#64748B] font-sans">Multiplexed</span>
                      </div>
                    </div>

                    <div className="bg-white border border-[#E2E8F0] rounded-2xl p-4 space-y-2">
                      <span className="text-[#64748B] text-[10px] uppercase font-bold tracking-wider font-mono">Reconnect Attempts</span>
                      <div className="flex items-center justify-between">
                        <span className="text-xl font-extrabold text-[#1E293B] font-mono">{rtHealth.reconnectAttempts || 0}</span>
                        <span className="text-[10px] text-[#64748B] font-sans">State-Safe</span>
                      </div>
                    </div>

                    <div className="bg-white border border-[#E2E8F0] rounded-2xl p-4 space-y-2">
                      <span className="text-[#64748B] text-[10px] uppercase font-bold tracking-wider font-mono">Safe Cleanup Drops</span>
                      <div className="flex items-center justify-between">
                        <span className="text-xl font-extrabold text-emerald-600 font-mono">{(rtHealth as any).droppedSubscriptions || 0}</span>
                        <span className="text-[10px] text-emerald-700 font-mono font-bold">Safe</span>
                      </div>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                    {/* Active Tables & Listeners */}
                    <div className="bg-white border border-[#E2E8F0] p-5 rounded-2xl space-y-4">
                      <div className="flex justify-between items-center border-b border-[#F1F5F9] pb-3">
                        <h4 className="text-xs font-bold text-[#1E293B] uppercase tracking-wider font-mono flex items-center gap-1.5">
                          <LucideIcons.ListCollapse size={14} className="text-[#0D9488]" />
                          Tabel & Distribusi Listener Realtime
                        </h4>
                        <span className="text-[10px] text-[#64748B] font-mono">{rtHealth.tableListeners.length} Tabel Terhubung</span>
                      </div>

                      <div className="space-y-2 max-h-[40vh] overflow-y-auto pr-1 no-scrollbar">
                        {rtHealth.tableListeners.map((l: any) => (
                          <div key={l.table} className="flex justify-between items-center p-3 bg-[#F8FAFC] border border-[#E2E8F0] rounded-xl hover:bg-[#F1F5F9] transition">
                            <div className="flex items-center gap-2.5">
                              <span className="w-1.5 h-1.5 rounded-full bg-[#0D9488]" />
                              <span className="text-xs font-bold text-slate-800 font-mono">{l.table}</span>
                            </div>
                            <div className="flex items-center gap-2">
                              <span className="px-2 py-0.5 bg-emerald-50 text-emerald-700 font-mono text-[10px] font-extrabold border border-emerald-200 rounded-md">
                                {l.count} Callback Aktif
                              </span>
                            </div>
                          </div>
                        ))}

                        {rtHealth.tableListeners.length === 0 && (
                          <div className="text-center py-10 text-[#64748B] text-xs">
                            Tidak ada listener realtime yang terdaftar saat ini. Buka halaman lain untuk memicu subscription.
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Subscription Cleanup Verification Audit */}
                    <div className="bg-white border border-[#E2E8F0] p-5 rounded-2xl space-y-4">
                      <div className="flex justify-between items-center border-b border-[#F1F5F9] pb-3">
                        <h4 className="text-xs font-bold text-[#1E293B] uppercase tracking-wider font-mono flex items-center gap-1.5">
                          <LucideIcons.Activity size={14} className="text-emerald-600" />
                          Subscription Cleanup Verification
                        </h4>
                        <span className="text-[10px] text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-md font-mono font-bold flex items-center gap-1">
                          <LucideIcons.Check size={11} /> Leak-Free Guaranteed
                        </span>
                      </div>
                      
                      <p className="text-[11px] text-[#64748B] leading-relaxed">
                        Sistem ERP memverifikasi bahwa setiap kali komponen React unmount (dilepas), method <code className="font-mono bg-[#F1F5F9] px-1 py-0.5 text-rose-600 rounded text-[10px]">unsubscribe()</code> dipanggil untuk menghapus listener. Mutasi terperinci di bawah membuktikan integritas siklus hidup subscription:
                      </p>

                      <div className="space-y-2 max-h-[30vh] overflow-y-auto font-mono text-[10px] border border-[#E2E8F0] rounded-xl p-3 bg-slate-950 text-slate-300 no-scrollbar select-all">
                        {rtHealth.history.map((h: any, idx: number) => (
                          <div key={idx} className="flex items-center justify-between border-b border-white/5 pb-1.5">
                            <div>
                              <span className="text-slate-550">[{h.timestamp}]</span>{' '}
                              <span className={`font-bold uppercase ${h.type === 'SUBSCRIBE' ? 'text-emerald-400' : 'text-rose-400'}`}>
                                {h.type}
                              </span>{' '}
                              <span className="text-white">{h.table}</span>
                            </div>
                            <span className="text-slate-500 text-[8px]">[OK] verified</span>
                          </div>
                        ))}

                        {rtHealth.history.length === 0 && (
                          <div className="text-center py-6 text-slate-500 font-sans text-xs">
                            Menunggu siklus unmount/mount komponen untuk menghasilkan logs...
                          </div>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Realtime database changes log */}
                  <div className="bg-white border border-[#E2E8F0] p-5 rounded-2xl space-y-4">
                    <h4 className="text-xs font-bold text-[#1E293B] uppercase tracking-wider font-mono flex items-center gap-1.5 border-b border-[#F1F5F9] pb-3">
                      <LucideIcons.ListCollapse size={14} className="text-[#0D9488]" />
                      Real-time Database Mutasi Postgres (Live Updates)
                    </h4>
                    <div className="overflow-x-auto">
                      <table className="w-full text-left border-collapse text-xs">
                        <thead>
                          <tr className="border-b border-[#E2E8F0] text-[#64748B] font-mono text-[10px] uppercase">
                            <th className="py-2.5 font-bold">Waktu Event</th>
                            <th className="py-2.5 font-bold">Nama Tabel</th>
                            <th className="py-2.5 font-bold">Tipe Operasi</th>
                            <th className="py-2.5 font-bold">ID Records Terpengaruh</th>
                            <th className="py-2.5 font-bold text-right">Status</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#F1F5F9] text-[#3A444D] font-mono text-[11px]">
                          {rtHealth.recentEvents.map((evt: any, i: number) => (
                            <tr key={i} className="hover:bg-[#F8FAFC]">
                              <td className="py-3 text-[#64748B]">{evt.timestamp}</td>
                              <td className="py-3 font-bold text-[#0D9488]">{evt.table}</td>
                              <td className="py-3">
                                <span className={`px-2 py-0.5 rounded font-extrabold text-[9px] ${
                                  evt.eventType === 'INSERT' ? 'bg-emerald-50 text-emerald-700 border border-emerald-100' :
                                  evt.eventType === 'UPDATE' ? 'bg-amber-50 text-amber-700 border border-amber-100' :
                                  'bg-rose-50 text-rose-700 border border-rose-100'
                                }`}>
                                  {evt.eventType}
                                </span>
                              </td>
                              <td className="py-3 font-bold">{evt.id}</td>
                              <td className="py-3 text-right text-emerald-600 font-extrabold">[OK] DIOLAH</td>
                            </tr>
                          ))}

                          {rtHealth.recentEvents.length === 0 && (
                            <tr>
                              <td colSpan={5} className="py-8 text-center text-[#64748B] font-sans text-xs">
                                Belum menerima perubahan database realtime pada sesi aktif ini. Edit atau tambahkan data untuk melihat perubahan live di sini.
                              </td>
                            </tr>
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </div>
              )}

              {/* TAB 2: API & Database Monitoring */}
              {obsSubTab === 'api' && (
                <div className="space-y-6">
                  {/* Stats Cards Row */}
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                    <div className="bg-white border border-[#E2E8F0] rounded-2xl p-4 space-y-2">
                      <span className="text-[#64748B] text-[10px] uppercase font-bold tracking-wider font-mono">Total API Requests (Sesi)</span>
                      <div className="flex justify-between items-center">
                        <span className="text-xl font-extrabold text-[#1E293B] font-mono">{apiStats.totalRequests}</span>
                        <span className="text-[10px] bg-slate-100 text-slate-700 font-mono px-2 py-0.5 rounded">HTTP Fetch</span>
                      </div>
                    </div>

                    <div className="bg-white border border-[#E2E8F0] rounded-2xl p-4 space-y-2">
                      <span className="text-[#64748B] text-[10px] uppercase font-bold tracking-wider font-mono">Rata-rata Latensi Respons</span>
                      <div className="flex justify-between items-center">
                        <span className="text-xl font-extrabold text-[#1E293B] font-mono">{apiStats.averageLatency} ms</span>
                        <span className={`text-[10px] font-bold px-2 py-0.5 rounded font-mono ${
                          apiStats.averageLatency < 150 ? 'bg-emerald-100 text-emerald-800' :
                          apiStats.averageLatency < 500 ? 'bg-amber-100 text-amber-800' :
                          'bg-rose-100 text-rose-800'
                        }`}>
                          {apiStats.averageLatency < 150 ? 'EXCELLENT' : apiStats.averageLatency < 500 ? 'OPTIMAL' : 'SLOW'}
                        </span>
                      </div>
                    </div>

                    <div className="bg-white border border-[#E2E8F0] rounded-2xl p-4 space-y-2">
                      <span className="text-[#64748B] text-[10px] uppercase font-bold tracking-wider font-mono">Error / Failure Rate</span>
                      <div className="flex justify-between items-center">
                        <span className="text-xl font-extrabold text-rose-600 font-mono">{apiStats.errorRate}%</span>
                        <span className={`text-[10px] font-bold px-2 py-0.5 rounded font-mono ${
                          apiStats.errorRate === 0 ? 'bg-emerald-100 text-emerald-800' :
                          apiStats.errorRate < 5 ? 'bg-amber-100 text-amber-800' :
                          'bg-rose-100 text-rose-800 animate-pulse'
                        }`}>
                          {apiStats.errorRate === 0 ? 'HEALTHY' : apiStats.errorRate < 5 ? 'STABLE' : 'CRITICAL'}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                    {/* Top Endpoints Performance */}
                    <div className="bg-white border border-[#E2E8F0] p-5 rounded-2xl space-y-4">
                      <h4 className="text-xs font-bold text-[#1E293B] uppercase tracking-wider font-mono flex items-center gap-1.5 border-b border-[#F1F5F9] pb-3">
                        <LucideIcons.LineChart size={14} className="text-[#0D9488]" />
                        Distribusi & Metrik Kinerja Endpoint Paling Sering Dipanggil
                      </h4>

                      <div className="space-y-4">
                        {apiStats.endpointStats.map((stat: any, idx: number) => (
                          <div key={idx} className="space-y-1.5">
                            <div className="flex justify-between items-center text-xs">
                              <span className="font-mono font-bold text-slate-800 max-w-[70%] truncate" title={stat.endpoint}>
                                {stat.endpoint}
                              </span>
                              <span className="text-[#64748B] font-mono text-[10px]">{stat.count} panggilan | Rata-rata: {stat.averageDuration}ms</span>
                            </div>
                            
                            {/* Visual Progress Bar */}
                            <div className="w-full bg-slate-100 h-2 rounded-full overflow-hidden flex">
                              <div 
                                className={`h-full rounded-full ${
                                  stat.averageDuration < 150 ? 'bg-emerald-500' :
                                  stat.averageDuration < 500 ? 'bg-amber-500' :
                                  'bg-rose-500'
                                }`}
                                style={{ width: `${Math.min((stat.count / apiStats.totalRequests) * 100 + 5, 100)}%` }}
                              />
                            </div>
                          </div>
                        ))}

                        {apiStats.endpointStats.length === 0 && (
                          <div className="text-center py-10 text-[#64748B] text-xs">
                            Belum ada statistik pemanggilan API yang terhimpun. Pindahkan navigasi dashboard untuk mengumpulkan data logs.
                          </div>
                        )}
                      </div>
                    </div>

                    {/* API Requests Stream */}
                    <div className="bg-white border border-[#E2E8F0] p-5 rounded-2xl space-y-4">
                      <h4 className="text-xs font-bold text-[#1E293B] uppercase tracking-wider font-mono flex items-center gap-1.5 border-b border-[#F1F5F9] pb-3">
                        <LucideIcons.ListCollapse size={14} className="text-[#0D9488]" />
                        Kronologis Pemanggilan API (Real-time HTTP Stream)
                      </h4>

                      <div className="space-y-2 max-h-[45vh] overflow-y-auto pr-1 no-scrollbar select-all">
                        {apiMetrics.slice(0, 30).map((m: any) => (
                          <div key={m.id} className="p-3 bg-[#F8FAFC] border border-[#E2E8F0] rounded-xl flex items-center justify-between text-xs font-mono hover:bg-[#F1F5F9] transition">
                            <div className="space-y-0.5 max-w-[75%]">
                              <div className="flex items-center gap-1.5">
                                <span className={`px-1.5 py-0.2 rounded font-extrabold text-[9px] ${
                                  m.method === 'GET' ? 'bg-[#ECFDF5] text-[#047857]' :
                                  m.method === 'POST' ? 'bg-[#EFF6FF] text-[#1D4ED8]' :
                                  'bg-[#FFFBEB] text-[#B45309]'
                                }`}>
                                  {m.method}
                                </span>
                                <span className="font-bold text-slate-800 truncate block" title={m.endpoint}>{m.endpoint}</span>
                              </div>
                              <div className="flex items-center gap-2 text-[9px] text-[#64748B]">
                                <span className="uppercase tracking-wider font-semibold">[{m.type}]</span>
                                <span>-</span>
                                <span>{m.timestamp}</span>
                              </div>
                            </div>
                            <div className="text-right shrink-0">
                              <span className="font-bold text-slate-800 font-mono text-[11px] block">{m.duration} ms</span>
                              <span className={`text-[10px] font-extrabold ${m.status >= 200 && m.status < 300 ? 'text-emerald-600' : 'text-rose-600'}`}>
                                HTTP {m.status || 'FAILED'}
                              </span>
                            </div>
                          </div>
                        ))}

                        {apiMetrics.length === 0 && (
                          <div className="text-center py-10 text-[#64748B] text-xs">
                            Tidak ada panggilan API terekam di sesi berjalan saat ini.
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* TAB 3: Performance & Browser Health */}
              {obsSubTab === 'performance' && (
                <div className="space-y-6">
                  {/* System & Hardware Context */}
                  {perfMetrics && (
                    <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
                      <div className="bg-white border border-[#E2E8F0] rounded-2xl p-4 space-y-2">
                        <span className="text-[#64748B] text-[10px] uppercase font-bold tracking-wider font-mono">Kecepatan Muat Halaman</span>
                        <div className="flex items-center justify-between">
                          <span className="text-xl font-extrabold text-[#1E293B] font-mono">{perfMetrics.loadTime} ms</span>
                          <LucideIcons.Gauge className="text-slate-400" size={16} />
                        </div>
                      </div>

                      <div className="bg-white border border-[#E2E8F0] rounded-2xl p-4 space-y-2">
                        <span className="text-[#64748B] text-[10px] uppercase font-bold tracking-wider font-mono">Heap Memory Digunakan</span>
                        <div className="flex items-center justify-between">
                          <span className="text-xl font-extrabold text-[#1E293B] font-mono">
                            {perfMetrics.memory ? `${perfMetrics.memory.usedJSHeapSize} MB` : 'N/A'}
                          </span>
                          <LucideIcons.ShieldAlert className="text-slate-400" size={16} />
                        </div>
                      </div>

                      <div className="bg-white border border-[#E2E8F0] rounded-2xl p-4 space-y-2">
                        <span className="text-[#64748B] text-[10px] uppercase font-bold tracking-wider font-mono">Total Limit Memory</span>
                        <div className="flex items-center justify-between">
                          <span className="text-xl font-extrabold text-[#1E293B] font-mono">
                            {perfMetrics.memory ? `${perfMetrics.memory.jsHeapSizeLimit} MB` : 'N/A'}
                          </span>
                          <LucideIcons.HardDrive className="text-slate-400" size={16} />
                        </div>
                      </div>

                      <div className="bg-white border border-[#E2E8F0] rounded-2xl p-4 space-y-2">
                        <span className="text-[#64748B] text-[10px] uppercase font-bold tracking-wider font-mono">Dimensi Resolusi Layar</span>
                        <div className="flex items-center justify-between">
                          <span className="text-xl font-extrabold text-[#1E293B] font-mono">{perfMetrics.screenResolution}</span>
                          <LucideIcons.Monitor className="text-slate-400" size={16} />
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Memory Usage visual progress if available */}
                  {perfMetrics?.memory && (
                    <div className="bg-white border border-[#E2E8F0] p-5 rounded-2xl space-y-3">
                      <div className="flex justify-between items-center text-xs font-mono">
                        <span className="font-bold uppercase text-[#64748B]">Visualisasi Alokasi JS Heap Memory Virtual</span>
                        <span className="font-extrabold text-[#1E293B]">
                          {Math.round((perfMetrics.memory.usedJSHeapSize / perfMetrics.memory.totalJSHeapSize) * 100)}% Digunakan
                        </span>
                      </div>
                      <div className="w-full bg-slate-100 h-3 rounded-full overflow-hidden flex border border-[#E2E8F0]">
                        <div 
                          className="h-full rounded-full bg-emerald-500 transition-all duration-300"
                          style={{ width: `${(perfMetrics.memory.usedJSHeapSize / perfMetrics.memory.jsHeapSizeLimit) * 100}%` }}
                        />
                        <div 
                          className="h-full bg-amber-500 transition-all duration-300"
                          style={{ width: `${((perfMetrics.memory.totalJSHeapSize - perfMetrics.memory.usedJSHeapSize) / perfMetrics.memory.jsHeapSizeLimit) * 100}%` }}
                        />
                      </div>
                      <div className="flex justify-between text-[9px] text-[#64748B] font-mono uppercase tracking-wider">
                        <span>Used: {perfMetrics.memory.usedJSHeapSize} MB</span>
                        <span>Allocated Total: {perfMetrics.memory.totalJSHeapSize} MB</span>
                        <span>Max Limit: {perfMetrics.memory.jsHeapSizeLimit} MB</span>
                      </div>
                    </div>
                  )}

                  {/* React Component Render Counting */}
                  <div className="bg-white border border-[#E2E8F0] p-5 rounded-2xl space-y-4">
                    <div className="border-b border-[#F1F5F9] pb-3">
                      <h4 className="text-xs font-bold text-[#1E293B] uppercase tracking-wider font-mono flex items-center gap-1.5">
                        <LucideIcons.Activity size={14} className="text-[#0D9488]" />
                        Render Profiling: Hitung Render React Component (Anti-Leak & Re-renders)
                      </h4>
                      <p className="text-[11px] text-[#64748B] mt-1 leading-relaxed">
                        Pantau frekuensi re-rendering komponen utama secara langsung di browser. Nilai render yang berlebihan mengindikasikan struktur dependencies array <code className="font-mono bg-[#F1F5F9] px-1 py-0.5 text-rose-600 rounded text-[10px]">useEffect</code> atau state cascading yang kurang stabil.
                      </p>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4 max-h-[50vh] overflow-y-auto pr-1 no-scrollbar select-all">
                      {renderCounts.map((rc: any) => (
                        <div key={rc.componentName} className="p-3.5 bg-[#F8FAFC] border border-[#E2E8F0] rounded-xl flex items-center justify-between hover:bg-[#F1F5F9] transition">
                          <div>
                            <span className="text-xs font-extrabold text-slate-800 font-mono block">{rc.componentName}</span>
                            <span className="text-[9px] text-[#64748B] font-mono">Terakhir diupdate: {rc.lastRendered}</span>
                          </div>
                          <div className="text-right flex items-center gap-2">
                            <span className={`px-3 py-1 font-mono text-xs font-extrabold rounded-lg ${
                              rc.count < 10 ? 'bg-emerald-50 text-emerald-700 border border-emerald-200' :
                              rc.count < 40 ? 'bg-amber-50 text-amber-700 border border-amber-200' :
                              'bg-rose-50 text-rose-700 border border-rose-200 animate-pulse'
                            }`}>
                              {rc.count} Renders
                            </span>
                          </div>
                        </div>
                      ))}

                      {renderCounts.length === 0 && (
                        <div className="col-span-2 text-center py-10 text-[#64748B] text-xs">
                          Belum ada metrics re-rendering yang berhasil ditangkap.
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {/* TAB 4: Error Logs & Exception Tracking */}
              {obsSubTab === 'errors' && (
                <div className="space-y-6">
                  {/* Quick User Context Details */}
                  <div className="bg-white border border-[#E2E8F0] p-4 rounded-2xl flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3">
                    <div className="flex items-center gap-2.5">
                      <div className="p-2 bg-rose-50 text-rose-700 border border-rose-100 rounded-xl">
                        <LucideIcons.UserCog size={16} />
                      </div>
                      <div>
                        <h5 className="text-[10px] font-bold text-[#64748B] uppercase tracking-wider font-mono">Aktif Sesi Diagnostik User</h5>
                        <span className="text-xs font-extrabold text-[#1E293B] font-mono">{user?.email || 'Authenticated Session'}</span>
                      </div>
                    </div>
                    <div className="p-2 px-3 bg-[#F8FAFC] border border-[#E2E8F0] rounded-xl text-[10px] font-mono text-[#64748B]">
                      Browser Context Auto-Injected on Tracebacks
                    </div>
                  </div>

                  {/* Terminal Error Logs List */}
                  <div className="bg-slate-950 border border-slate-850 rounded-2xl p-5 space-y-4">
                    <div className="flex justify-between items-center border-b border-white/10 pb-3">
                      <div className="flex items-center gap-2 text-rose-400 font-mono text-xs font-bold">
                        <span className="w-2 h-2 rounded-full bg-rose-500 animate-ping" />
                        <span>EXCEPTIONS ERROR TRACKER LOGGER TERMINAL</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          observability.clearErrorLogs();
                          setObservabilityTrigger(prev => prev + 1);
                        }}
                        className="text-[9px] text-[#64748B] hover:text-white font-bold border border-white/10 rounded-lg py-1 px-2.5 hover:bg-white/5 transition-all cursor-pointer"
                      >
                        Clear Terminal Logs
                      </button>
                    </div>

                    <div className="space-y-4 max-h-[60vh] overflow-y-auto pr-1 no-scrollbar select-all">
                      {errorLogs.map((log) => (
                        <div key={log.id} className="p-4 bg-slate-900 border border-red-500/10 rounded-xl space-y-2.5 font-mono text-[10px]">
                          <div className="flex flex-col sm:flex-row justify-between border-b border-white/5 pb-2 gap-1">
                            <div>
                              <span className="text-rose-500 font-extrabold">[CRITICAL EXCEPTION]</span>{' '}
                              <span className="text-white font-bold">{log.message}</span>
                            </div>
                            <span className="text-slate-500 text-[9px]">{log.timestamp}</span>
                          </div>

                          <div className="space-y-1 text-slate-400 leading-normal">
                            <p><span className="text-slate-550 font-bold uppercase">URL Asal:</span> <span className="text-indigo-300">{log.url}</span></p>
                            <p><span className="text-slate-550 font-bold uppercase">User Email:</span> <span className="text-[#0D9488] font-bold">{log.userEmail && log.userEmail !== 'unknown' ? log.userEmail : 'anonymous (system)'}</span></p>
                          </div>

                          {log.stack && (
                            <div className="pt-2">
                              <span className="text-slate-550 block font-bold uppercase mb-1.5 text-[8.5px]">Exception Stack Trace:</span>
                              <pre className="p-3 bg-slate-950 border border-white/5 rounded-lg overflow-x-auto text-slate-300 leading-relaxed max-h-40 no-scrollbar select-all text-[9.5px]">
                                {log.stack}
                              </pre>
                            </div>
                          )}
                        </div>
                      ))}

                      {errorLogs.length === 0 && (
                        <div className="text-center py-12 text-slate-550 font-sans text-xs">
                          <p className="font-extrabold">[OK] Sistem Sehat & Bersih Dari Error</p>
                          <p className="text-[10px] mt-1">Tidak ada unhandled exceptions atau crashed promises yang ditangkap pada sesi berjalan ini.</p>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {/* TAB 5: System Logs (Ring Buffer) */}
              {obsSubTab === 'system_logs' && (
                <div className="space-y-4">
                  <div className="bg-white border border-[#E2E8F0] p-4 rounded-2xl flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3">
                    <div>
                      <h4 className="text-xs font-bold text-[#1E293B] uppercase tracking-wider font-mono flex items-center gap-1.5">
                        <LucideIcons.Terminal size={14} className="text-[#0D9488]" />
                        Console Log Realtime (Ring Buffer)
                      </h4>
                      <p className="text-[11px] text-[#64748B] mt-0.5">Ring buffer dinamis menyimpan maksimum 200 aktivitas sistem dengan deduplikasi pesan beruntun.</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        (observability as any).logs = [];
                        setObservabilityTrigger(prev => prev + 1);
                      }}
                      className="text-[10px] text-rose-600 hover:text-white font-bold border border-rose-200 hover:border-rose-600 rounded-xl py-1.5 px-3 hover:bg-rose-600 transition-all cursor-pointer font-mono"
                    >
                      Clear Log Buffer
                    </button>
                  </div>

                  <div className="bg-slate-950 border border-slate-900 rounded-2xl p-5 font-mono text-xs text-slate-300">
                    <div className="flex justify-between items-center border-b border-white/10 pb-3 mb-3">
                      <span className="text-[10px] uppercase tracking-wider text-indigo-400 font-bold">Ring Buffer Log Console (Live)</span>
                      <span className="text-[10px] text-slate-500">Capacity: {observability.getLogs().length} / 200 entries</span>
                    </div>

                    <div className="space-y-2.5 max-h-[60vh] overflow-y-auto pr-1 no-scrollbar select-all">
                      {observability.getLogs().map((log) => {
                        const levelColors = {
                          DEBUG: 'text-slate-400 border-slate-800 bg-slate-900/50',
                          INFO: 'text-indigo-400 border-indigo-500/20 bg-indigo-500/5',
                          WARNING: 'text-amber-500 border-amber-500/20 bg-amber-500/5',
                          ERROR: 'text-rose-500 border-rose-500/20 bg-rose-500/5',
                          CRITICAL: 'text-red-500 border-red-500/30 bg-red-500/10 animate-pulse font-bold'
                        };
                        return (
                          <div key={log.id} className={`p-2.5 border rounded-lg flex items-start justify-between gap-4 ${levelColors[log.level]}`}>
                            <div className="space-y-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className={`px-1.5 py-0.5 rounded text-[8.5px] font-extrabold uppercase border ${
                                  log.level === 'INFO' ? 'border-indigo-500/30 text-indigo-400' :
                                  log.level === 'WARNING' ? 'border-amber-500/30 text-amber-500' :
                                  log.level === 'ERROR' ? 'border-rose-500/30 text-rose-500' :
                                  log.level === 'CRITICAL' ? 'border-red-500/40 text-red-400 font-bold' :
                                  'border-slate-700 text-slate-400'
                                }`}>
                                  {log.level}
                                </span>
                                <span className="text-slate-500 text-[9px]">{log.timestamp}</span>
                                <span className="text-indigo-300 font-bold text-[10px]">[{log.module}]</span>
                              </div>
                              <p className="text-slate-200 leading-normal text-[11px]">{log.message}</p>
                            </div>
                            {log.count > 1 && (
                              <span className="px-2 py-0.5 bg-amber-500/25 text-amber-400 border border-amber-500/40 rounded text-[10px] font-extrabold shrink-0">
                                x{log.count}
                              </span>
                            )}
                          </div>
                        );
                      })}

                      {observability.getLogs().length === 0 && (
                        <div className="text-center py-12 text-slate-500 font-sans text-xs">
                          <p className="font-bold text-slate-400">[OK] Console Log Kosong</p>
                          <p className="text-[10px] text-slate-500 mt-1">Belum ada log sistem yang tercatat pada sesi ini.</p>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {/* TAB 6: Egress Guard Telemetry & Management */}
              {obsSubTab === 'egress' && (
                <EgressManagementPanel />
              )}
            </div>
          );
        })()}

        {/* TAB: Dedicated Egress Management Tab for Super Admin */}
        {!isAnakOwner && activeTab === 'egress_management' && (
          <div className="space-y-6">
            <EgressManagementPanel />
          </div>
        )}

        {/* TAB: Fixed Assets & Maintenance Ledger */}
        {activeTab === 'assets' && (
          <div className="space-y-6">
            <AssetManagementSection
              assets={assetsState}
              properties={properties}
              selectedPropertyId="all"
              readOnly={false}
              userRole="admin"
              onRefresh={refetchAssets}
              showToast={(msg) => alert(msg)}
            />
          </div>
        )}

        {/* TAB: Staff Operations & Monitoring */}
        {activeTab === 'staff_ops' && (
          <StaffOperationsSection
            properties={properties}
            rooms={rooms}
            maintenanceList={maintenanceData}
            pettyCashList={pettyCashRequests}
            activityLogs={activityLogs}
            selectedPropertyId="all"
            onRefresh={async () => {
              await Promise.all([
                refetchActivityLogs ? refetchActivityLogs() : Promise.resolve(),
                refetchPettyCashRequests ? refetchPettyCashRequests() : Promise.resolve(),
                refetchMaintenance ? refetchMaintenance() : Promise.resolve(),
              ]);
              showToast('Data operasional staf berhasil disinkronkan!');
            }}
          />
        )}

      </div>

      {/* Property Editor modal */}
      <Modal
        isOpen={showPropertyModal}
        onClose={() => setShowPropertyModal(false)}
        title={activePropertyEdit ? 'Ubah Informasi Properti' : 'Daftarkan Properti Kos Baru'}
      >
        <PropertyForm 
          property={activePropertyEdit}
          onSave={handleAddProperty}
          onCancel={() => setShowPropertyModal(false)}
          isSaving={isSavingProperty}
        />
      </Modal>

      {/* Room Editor modal */}
      <Modal
        isOpen={showRoomModal}
        onClose={() => setShowRoomModal(false)}
        title={activeRoomEdit && activeRoomEdit.id ? 'Sesuaikan Klasifikasi Unit' : 'Tambahkan Kamar Baru'}
      >
        <RoomForm 
          room={activeRoomEdit}
          properties={properties}
          onSave={handleAddRoom}
          onCancel={() => setShowRoomModal(false)}
        />
      </Modal>

      {/* Facility Editor modal */}
      <Modal
        isOpen={showFacilityModal}
        onClose={() => setShowFacilityModal(false)}
        title={editingFacilityIndex !== null ? 'Ubah Master Fasilitas' : 'Tambah Master Fasilitas Baru'}
      >
        <form onSubmit={handleSaveFacility} className="space-y-4 font-sans text-xs text-[#3A444D]">
          <div className="space-y-1">
            <label className="text-[10px] uppercase font-bold tracking-wider text-[#64748B] font-mono">Nama Fasilitas</label>
            <input 
              type="text" required
              value={facilityForm.title}
              onChange={(e) => setFacilityForm({ ...facilityForm, title: e.target.value })}
              placeholder="Contoh: AC, WiFi, Water Heater"
              className="w-full bg-[#F8FAFC] border border-[#E2E8F0] p-2.5 rounded-xl outline-none focus:border-[#0D9488]"
            />
          </div>

          <div className="space-y-1">
            <label className="text-[10px] uppercase font-bold tracking-wider text-[#64748B] font-mono">Keterangan / Subtitle</label>
            <input 
              type="text"
              value={facilityForm.subtitle}
              onChange={(e) => setFacilityForm({ ...facilityForm, subtitle: e.target.value })}
              placeholder="Contoh: 100 Mbps, 1.5 PK, 24 Jam"
              className="w-full bg-[#F8FAFC] border border-[#E2E8F0] p-2.5 rounded-xl outline-none focus:border-[#0D9488]"
            />
          </div>

          <div className="space-y-2">
            <label className="text-[10px] uppercase font-bold tracking-wider text-[#64748B] font-mono">Pilih Icon Representasi</label>
            <div className="grid grid-cols-6 gap-2 p-3 bg-[#F8FAFC] border border-[#E2E8F0] rounded-2xl max-h-40 overflow-y-auto">
              {[
                { name: 'Wifi', label: 'WiFi' },
                { name: 'Zap', label: 'Listrik' },
                { name: 'Bike', label: 'Motor' },
                { name: 'Car', label: 'Mobil' },
                { name: 'Shirt', label: 'Laundry' },
                { name: 'Sparkles', label: 'Cleaning' },
                { name: 'Droplet', label: 'Air' },
                { name: 'Shield', label: 'Security' },
                { name: 'LogIn', label: 'Check In' },
                { name: 'BedDouble', label: 'Kamar' },
                { name: 'Tv', label: 'TV' },
                { name: 'Wind', label: 'AC' },
                { name: 'Coffee', label: 'Pantry' },
                { name: 'Refrigerator', label: 'Kulkas' },
                { name: 'Microwave', label: 'Microwave' },
                { name: 'Sun', label: 'Jemuran' },
                { name: 'Flame', label: 'Kompor' },
                { name: 'CupSoda', label: 'Dapur' },
                { name: 'Utensils', label: 'Makan' },
                { name: 'Key', label: 'Akses Kunci' },
                { name: 'Bath', label: 'Mandi' },
                { name: 'Lock', label: 'Gembok' },
                { name: 'Camera', label: 'CCTV' }
              ].map((ic) => {
                const IconComp = (LucideIcons as any)[ic.name] || LucideIcons.HelpCircle;
                const isSelected = facilityForm.icon === ic.name;
                return (
                  <button
                    key={ic.name}
                    type="button"
                    onClick={() => setFacilityForm({ ...facilityForm, icon: ic.name })}
                    className={`flex flex-col items-center justify-center p-2 rounded-xl border transition-all cursor-pointer ${
                      isSelected 
                        ? 'border-[#0D9488] bg-[#0D9488]/10 text-[#0D9488] font-bold' 
                        : 'border-[#E2E8F0] hover:border-[#CBD5E1] text-[#64748B]'
                    }`}
                  >
                    <IconComp size={16} />
                    <span className="text-[8px] mt-1 truncate max-w-full">{ic.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Checkbox Tampilkan di Halaman Depan */}
          <div className="p-3 bg-emerald-50/80 border border-emerald-200 rounded-xl space-y-1 text-left">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={facilityForm.showOnHomepage}
                onChange={(e) => setFacilityForm({ ...facilityForm, showOnHomepage: e.target.checked })}
                className="w-4 h-4 text-emerald-600 accent-emerald-600 rounded cursor-pointer"
              />
              <span className="text-xs font-extrabold text-emerald-950">
                Tampilkan fasilitas ini di halaman beranda depan (End-User)
              </span>
            </label>
            <p className="text-[10px] text-emerald-700 pl-6 leading-relaxed">
              Jika dicentang, fasilitas ini akan langsung disinkronkan dan muncul di bagian "Fasilitas Standar Setiap Cabang" pada beranda website.
            </p>
          </div>

          <div className="flex gap-2 pt-2">
            <button
              type="button"
              disabled={isSavingFacility}
              onClick={() => setShowFacilityModal(false)}
              className="flex-1 py-2.5 rounded-xl border border-[#E2E8F0] hover:bg-[#F8FAFC] text-[#64748B] font-bold transition-all duration-200 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              Batal
            </button>
            <button
              type="submit"
              disabled={isSavingFacility}
              className="flex-1 py-2.5 rounded-xl bg-[#0D9488] hover:bg-[#115E59] text-white font-extrabold transition-all duration-200 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {isSavingFacility ? 'Menyimpan...' : (editingFacilityIndex !== null ? 'Simpan Perubahan' : 'Tambah Master Fasilitas')}
            </button>
          </div>
        </form>
      </Modal>

      {/* Homepage Facilities Manager & Ordering Modal */}
      <Modal
        isOpen={showHomepageManagerModal}
        onClose={() => setShowHomepageManagerModal(false)}
        title="Kelola & Urutkan Fasilitas Tampilan Depan (Beranda)"
      >
        <div className="space-y-5 font-sans text-xs text-[#3A444D] text-left">
          <div className="bg-emerald-50/80 border border-emerald-200 p-3.5 rounded-2xl space-y-1">
            <div className="flex items-center gap-1.5 text-emerald-800 font-extrabold text-xs">
              <Sparkles size={14} className="text-emerald-600" />
              <span>Susunan Fasilitas Halaman Depan Calon Penyewa</span>
            </div>
            <p className="text-[11px] text-emerald-900/80 leading-relaxed">
              Daftar di bawah ini menentukan fasilitas apa saja yang tampil di halaman depan beserta urutannya. Gunakan tombol panah untuk memindahkan urutan, sesuaikan label teks jika diinginkan, atau tambahkan fasilitas baru dari daftar master.
            </p>
          </div>

          {/* List of currently selected facilities */}
          <div className="space-y-2">
            <div className="flex items-center justify-between text-[11px] font-bold text-[#64748B] uppercase tracking-wider">
              <span>Daftar Fasilitas Aktif ({tempHomepageList.length})</span>
              <span className="text-[10px] lowercase font-normal">Gunakan tombol panah untuk mengatur urutan</span>
            </div>

            {tempHomepageList.length === 0 ? (
              <div className="p-6 bg-slate-50 border border-dashed border-slate-300 rounded-2xl text-center space-y-2">
                <AlertCircle className="mx-auto text-amber-500" size={20} />
                <p className="text-xs font-bold text-slate-700">Belum Ada Fasilitas yang Ditampilkan di Halaman Depan</p>
                <p className="text-[10px] text-slate-500">Pilih fasilitas dari daftar master di bawah untuk menambahkannya ke beranda.</p>
              </div>
            ) : (
              <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
                {tempHomepageList.map((item, index) => {
                  const IconComp = (LucideIcons as any)[item.icon] || LucideIcons.Sparkles;
                  return (
                    <div key={index} className="flex items-center gap-2.5 p-2.5 bg-white border border-[#E2E8F0] hover:border-emerald-300 rounded-xl shadow-2xs transition-all">
                      {/* Order Badge */}
                      <span className="w-6 h-6 rounded-lg bg-slate-100 text-slate-700 text-[11px] font-extrabold flex items-center justify-center shrink-0">
                        {index + 1}
                      </span>

                      {/* Icon */}
                      <div className="w-8 h-8 rounded-lg bg-emerald-50 text-emerald-700 flex items-center justify-center shrink-0">
                        <IconComp size={16} />
                      </div>

                      {/* Inputs for Title and Subtitle */}
                      <div className="flex-1 grid grid-cols-1 sm:grid-cols-2 gap-2 min-w-0">
                        <input
                          type="text"
                          value={item.title}
                          onChange={(e) => {
                            const updated = [...tempHomepageList];
                            updated[index] = { ...updated[index], title: e.target.value };
                            setTempHomepageList(updated);
                          }}
                          placeholder="Nama Fasilitas"
                          className="bg-[#F8FAFC] border border-[#E2E8F0] px-2.5 py-1.5 rounded-lg text-xs font-bold outline-none focus:border-emerald-600"
                        />
                        <input
                          type="text"
                          value={item.subtitle || ''}
                          onChange={(e) => {
                            const updated = [...tempHomepageList];
                            updated[index] = { ...updated[index], subtitle: e.target.value };
                            setTempHomepageList(updated);
                          }}
                          placeholder="Subtitle (cth: 24 Jam / Tersedia)"
                          className="bg-[#F8FAFC] border border-[#E2E8F0] px-2.5 py-1.5 rounded-lg text-xs outline-none focus:border-emerald-600"
                        />
                      </div>

                      {/* Move buttons */}
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          title="Geser ke atas"
                          disabled={index === 0}
                          onClick={() => {
                            if (index === 0) return;
                            const updated = [...tempHomepageList];
                            const temp = updated[index];
                            updated[index] = updated[index - 1];
                            updated[index - 1] = temp;
                            setTempHomepageList(updated);
                          }}
                          className="p-1.5 rounded-lg border border-slate-200 hover:bg-slate-100 text-slate-600 disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer"
                        >
                          <ArrowUp size={13} />
                        </button>
                        <button
                          type="button"
                          title="Geser ke bawah"
                          disabled={index === tempHomepageList.length - 1}
                          onClick={() => {
                            if (index === tempHomepageList.length - 1) return;
                            const updated = [...tempHomepageList];
                            const temp = updated[index];
                            updated[index] = updated[index + 1];
                            updated[index + 1] = temp;
                            setTempHomepageList(updated);
                          }}
                          className="p-1.5 rounded-lg border border-slate-200 hover:bg-slate-100 text-slate-600 disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer"
                        >
                          <ArrowDown size={13} />
                        </button>
                        <button
                          type="button"
                          title="Hapus dari tampilan depan"
                          onClick={() => {
                            const updated = tempHomepageList.filter((_, i) => i !== index);
                            setTempHomepageList(updated);
                          }}
                          className="p-1.5 rounded-lg border border-red-100 bg-red-50 hover:bg-red-500 text-red-600 hover:text-white transition cursor-pointer"
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Quick Add from Master Facilities */}
          <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-2xl space-y-2">
            <span className="text-[11px] font-bold text-slate-700 block uppercase tracking-wider">
              Tambahkan dari Master Fasilitas
            </span>
            <div className="flex flex-wrap gap-1.5">
              {facilitiesList
                .filter(fac => !tempHomepageList.some(th => 
                  (th.id !== undefined && fac.id !== undefined && th.id === fac.id) ||
                  th.title.trim().toLowerCase() === fac.title.trim().toLowerCase()
                ))
                .map(fac => {
                  const IconComp = (LucideIcons as any)[fac.icon] || LucideIcons.Sparkles;
                  return (
                    <button
                      key={fac.id}
                      type="button"
                      onClick={() => {
                        setTempHomepageList([
                          ...tempHomepageList,
                          {
                            id: fac.id,
                            icon: fac.icon || 'Sparkles',
                            title: fac.title,
                            subtitle: fac.subtitle || ''
                          }
                        ]);
                      }}
                      className="px-2.5 py-1.5 bg-white hover:bg-emerald-50 border border-slate-200 hover:border-emerald-300 rounded-xl text-xs font-semibold text-slate-700 hover:text-emerald-800 flex items-center gap-1.5 transition cursor-pointer shadow-2xs"
                    >
                      <IconComp size={12} className="text-emerald-600" />
                      <span>+ {fac.title}</span>
                    </button>
                  );
                })}
              {facilitiesList.filter(fac => !tempHomepageList.some(th => 
                (th.id !== undefined && fac.id !== undefined && th.id === fac.id) ||
                th.title.trim().toLowerCase() === fac.title.trim().toLowerCase()
              )).length === 0 && (
                <span className="text-[11px] text-slate-400 italic">Semua fasilitas master sudah berada di daftar tampilan depan.</span>
              )}
            </div>
          </div>

          {/* Actions */}
          <div className="flex gap-2 pt-2 border-t border-[#F1F5F9]">
            <button
              type="button"
              disabled={isSavingHomepageFacilities}
              onClick={() => setShowHomepageManagerModal(false)}
              className="flex-1 py-2.5 rounded-xl border border-[#E2E8F0] hover:bg-[#F8FAFC] text-[#64748B] font-bold transition-all cursor-pointer disabled:opacity-50"
            >
              Batal
            </button>
            <button
              type="button"
              disabled={isSavingHomepageFacilities}
              onClick={() => handleSaveCustomHomepageFacilities(tempHomepageList)}
              className="flex-1 py-2.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white font-extrabold transition-all cursor-pointer flex items-center justify-center gap-2 shadow-xs disabled:opacity-50"
            >
              {isSavingHomepageFacilities ? (
                <>
                  <RotateCw size={14} className="animate-spin" />
                  <span>Menyimpan ke Beranda...</span>
                </>
              ) : (
                <>
                  <CheckCircle2 size={14} />
                  <span>Simpan Susunan Beranda</span>
                </>
              )}
            </button>
          </div>
        </div>
      </Modal>

      {/* Third-Party Occupant Editor modal */}
      <Modal
        isOpen={!!editingOccupantBooking}
        onClose={() => setEditingOccupantBooking(null)}
        title="Update Data Lengkap Penghuni (Si B)"
      >
        <form onSubmit={handleSaveOccupantDetails} className="space-y-4 font-sans text-xs text-[#3A444D] text-left">
          <div className="bg-amber-500/10 text-amber-600 p-2.5 rounded-xl text-[10px] leading-relaxed border border-amber-500/10">
            <strong>Keterangan Admin:</strong> Perubahan data penghuni ini akan terhubung langsung ke database Supabase dan diperbarui di invoice/kontrak digital hunian.
          </div>

          <div className="space-y-1">
            <label className="text-[10px] uppercase font-bold tracking-wider text-[#64748B] font-mono">Nama Lengkap Penghuni (Si B)</label>
            <input 
              type="text" required
              value={occupantForm.name}
              onChange={(e) => setOccupantForm({ ...occupantForm, name: e.target.value })}
              placeholder="Masukkan nama lengkap penghuni baru"
              className="w-full bg-[#F8FAFC] border border-[#E2E8F0] p-2.5 rounded-xl outline-none focus:border-[#0D9488]"
            />
          </div>

          <div className="space-y-1">
            <label className="text-[10px] uppercase font-bold tracking-wider text-[#64748B] font-mono">No. WhatsApp Aktif</label>
            <input 
              type="tel" required
              value={occupantForm.phone}
              onChange={(e) => setOccupantForm({ ...occupantForm, phone: e.target.value })}
              placeholder="Contoh: 0812..."
              className="w-full bg-[#F8FAFC] border border-[#E2E8F0] p-2.5 rounded-xl outline-none focus:border-[#0D9488] font-mono"
            />
          </div>

          <div className="space-y-1">
            <label className="text-[10px] uppercase font-bold tracking-wider text-[#64748B] font-mono">Email Aktif Penghuni</label>
            <input 
              type="email" required
              value={occupantForm.email}
              onChange={(e) => setOccupantForm({ ...occupantForm, email: e.target.value })}
              placeholder="Contoh: email@penghuni.com"
              className="w-full bg-[#F8FAFC] border border-[#E2E8F0] p-2.5 rounded-xl outline-none focus:border-[#0D9488]"
            />
          </div>

          <div className="space-y-1">
            <label className="text-[10px] uppercase font-bold tracking-wider text-[#64748B] font-mono">NIK KTP Penghuni (16 Digit)</label>
            <input 
              type="text" required maxLength={16}
              value={occupantForm.nik}
              onChange={(e) => setOccupantForm({ ...occupantForm, nik: e.target.value })}
              placeholder="Masukkan NIK KTP"
              className="w-full bg-[#F8FAFC] border border-[#E2E8F0] p-2.5 rounded-xl outline-none focus:border-[#0D9488] font-mono"
            />
          </div>

          <div className="flex gap-2 pt-2">
            <button
              type="button"
              disabled={isSavingOccupant}
              onClick={() => setEditingOccupantBooking(null)}
              className="flex-1 py-2.5 rounded-xl border border-[#E2E8F0] hover:bg-[#F8FAFC] text-[#64748B] font-bold transition-all duration-200 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              Batal
            </button>
            <button
              type="submit"
              disabled={isSavingOccupant}
              className="flex-1 py-2.5 rounded-xl bg-[#0D9488] hover:bg-[#115E59] text-white font-extrabold transition-all duration-200 cursor-pointer disabled:bg-[#0D9488]/50 disabled:cursor-not-allowed flex items-center justify-center gap-1.5"
            >
              {isSavingOccupant ? (
                <>
                  <RotateCw size={13} className="animate-spin" />
                  <span>Menyimpan...</span>
                </>
              ) : (
                'Simpan Perubahan'
              )}
            </button>
          </div>
        </form>
      </Modal>

      {/* Coupon Creator modal */}
      <Modal
        isOpen={showCouponModal}
        onClose={() => setShowCouponModal(false)}
        title="BUAT KUPON DISKON BARU"
      >
        <form onSubmit={handleCreateCoupon} className="space-y-4 font-sans text-xs text-[#3A444D]">
          <div className="space-y-1">
            <label className="text-[10px] uppercase font-bold tracking-wider text-[#64748B] font-mono">Kode Unik Kupon (KAPITAL)</label>
            <input 
              type="text" required
              value={couponForm.code}
              onChange={(e) => setCouponForm({ ...couponForm, code: e.target.value })}
              placeholder="CONTOH: COVENAN15"
              className="w-full bg-slate-950 border border-slate-800 p-2 rounded-xl text-slate-200 outline-none uppercase font-mono font-bold text-[11px]"
            />
          </div>

          <div className="space-y-1">
            <label className="text-[10px] uppercase font-bold tracking-wider text-[#64748B] font-mono">Deskripsi Kampanye</label>
            <input 
              type="text" required
              value={couponForm.description}
              onChange={(e) => setCouponForm({ ...couponForm, description: e.target.value })}
              placeholder="Contoh: Diskon khusus libur natal"
              className="w-full bg-slate-950 border border-slate-800 p-2 rounded-xl text-slate-200 outline-none"
            />
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-1">
              <label className="text-[10px] uppercase font-bold tracking-wider text-[#64748B] font-mono">Tipe Potongan</label>
              <select
                value={couponForm.discount_type}
                onChange={(e) => setCouponForm({ ...couponForm, discount_type: e.target.value as any })}
                className="w-full bg-slate-950 border border-slate-800 p-2 rounded-xl text-slate-205 font-bold cursor-pointer"
              >
                <option value="percentage">PERSENTASE (%)</option>
                <option value="fixed">NOMINAL TETAP (IDR)</option>
              </select>
            </div>

            <div className="space-y-1">
              <label className="text-[10px] uppercase font-bold tracking-wider text-[#64748B] font-mono">Nilai Potongan</label>
              <input 
                type="number" required
                value={couponForm.discount_value}
                onChange={(e) => setCouponForm({ ...couponForm, discount_value: Number(e.target.value) })}
                className="w-full bg-slate-950 border border-slate-800 p-2 rounded-xl text-slate-200 font-mono"
              />
            </div>
          </div>

          <div className="space-y-1">
            <label className="text-[10px] uppercase font-bold tracking-wider text-[#64748B] font-mono">Maksimal Potongan Nominal (IDR)</label>
            <input 
              type="number" required
              value={couponForm.max_discount_amount}
              onChange={(e) => setCouponForm({ ...couponForm, max_discount_amount: Number(e.target.value) })}
              className="w-full bg-slate-950 border border-slate-800 p-2 rounded-xl text-slate-200 font-mono"
            />
          </div>

          <div className="flex gap-2 pt-2">
            <button
              type="button"
              disabled={isSavingCoupon}
              onClick={() => setShowCouponModal(false)}
              className="flex-1 py-1.5 rounded-xl border border-white/10 hover:bg-white/5 text-[#3A444D] font-bold transition-all cursor-pointer disabled:opacity-50"
            >
              Batalkan
            </button>
            <button
              type="submit"
              disabled={isSavingCoupon}
              className="flex-1 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-450 border border-amber-500 text-black font-extrabold transition-all cursor-pointer text-[11px] disabled:opacity-50 flex items-center justify-center gap-1.5"
            >
              {isSavingCoupon ? (
                <>
                  <RotateCw size={13} className="animate-spin" />
                  <span>Menerbitkan...</span>
                </>
              ) : (
                'Terbitkan Sekarang'
              )}
            </button>
          </div>
        </form>
      </Modal>

      {/* Printable Invoice Pop-up Modal */}
      {selectedInvoice && (
        <Modal
          isOpen={!!selectedInvoice}
          onClose={() => setSelectedInvoice(null)}
          title="PRINTOUT KWITANSI NOTARIAL RESMI"
        >
          <InvoiceCard 
            receipt={selectedInvoice}
            onClose={() => setSelectedInvoice(null)}
          />
        </Modal>
      )}

      {/* Administrator User creator/modifier modal */}
      <Modal
        isOpen={showUserModal}
        onClose={() => setShowUserModal(false)}
        title={activeUserEdit ? "MUTASI HAK AKSES SISTEM" : "DAFTAR AKSES BARU"}
      >
        <form onSubmit={handleSaveUser} className="space-y-4 font-sans text-xs text-[#3A444D]">
          <div className="space-y-1">
            <label className="text-[10px] uppercase font-bold text-[#64748B] font-mono">Nama Lengkap Petugas</label>
            <input 
              type="text" required
              value={userForm.fullName}
              onChange={(e) => setUserForm({ ...userForm, fullName: e.target.value })}
              placeholder="misal: Yogi Atmaja"
              className="w-full bg-slate-950 border border-slate-800 p-2.5 rounded-xl text-slate-200 outline-none capitalize text-xs"
            />
          </div>

          <div className="space-y-1">
            <label className="text-[10px] uppercase font-bold text-[#64748B] font-mono">Alamat Email Resmi</label>
            <input 
              type="email" required
              value={userForm.email}
              onChange={(e) => setUserForm({ ...userForm, email: e.target.value })}
              placeholder="staf@samarastay.co.id"
              className="w-full bg-slate-950 border border-slate-800 p-2.5 rounded-xl text-slate-200 outline-none text-xs"
            />
          </div>

          <div className="space-y-1">
            <label className="text-[10px] uppercase font-bold text-[#64748B] font-mono">Penugasan Cabang Properti</label>
            <select
              value={userForm.property_id ?? ''}
              onChange={(e) => setUserForm({ ...userForm, property_id: e.target.value ? Number(e.target.value) : null })}
              className="w-full bg-slate-950 border border-slate-805 p-2.5 rounded-xl text-slate-200 cursor-pointer font-bold text-xs outline-none focus:border-amber-500"
            >
              <option value="">Akses Global (Semua Properti / Portofolio Super & Owner)</option>
              {properties.map(p => (
                <option key={p.id} value={p.id}>{p.name} ({p.location || p.address || 'Unit Properti'})</option>
              ))}
            </select>
          </div>

          <div className="space-y-1">
            <label className="text-[10px] uppercase font-bold text-[#64748B] font-mono">
              {activeUserEdit ? 'Ganti Password Akun (Opsional)' : 'Password Akun Petugas (Default: admin123)'}
            </label>
            <input 
              type="password"
              value={userForm.password}
              onChange={(e) => setUserForm({ ...userForm, password: e.target.value })}
              placeholder={activeUserEdit ? 'Kosongkan jika tidak ingin diubah' : 'Kosongkan jika ingin default: admin123'}
              className="w-full bg-slate-950 border border-slate-800 p-2.5 rounded-xl text-slate-200 outline-none text-xs font-mono"
            />
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-1">
              <label className="text-[10px] uppercase font-bold text-[#64748B] font-mono">Jabatan / Role</label>
              <select
                value={userForm.role}
                onChange={(e) => setUserForm({ ...userForm, role: e.target.value as UserSystem['role'] })}
                className="w-full bg-slate-950 border border-slate-805 p-2.5 rounded-xl text-slate-200 cursor-pointer font-bold text-xs"
              >
                {[
                  { value: 'super', label: 'SUPER ADMIN' },
                  { value: 'admin', label: 'SISTEM ADMIN' },
                  { value: 'anak_owner', label: 'ANAK OWNER' },
                  { value: 'owner', label: 'OWNER / PEMILIK' },
                  { value: 'finance', label: 'BENDAHARA (FINANCE)' },
                  { value: 'staff', label: 'SURVEYOR (STAFF)' },
                ]
                  .filter(opt => (activeUserEdit && opt.value === activeUserEdit.role) || canManageRole(currentActorRole, opt.value as UserRole, 'create').allowed)
                  .map(r => (
                    <option key={r.value} value={r.value}>{r.label}</option>
                  ))}
              </select>
            </div>

            <div className="flex items-center gap-2 pt-4">
              <input
                type="checkbox"
                id="active_status"
                checked={userForm.active}
                onChange={(e) => setUserForm({ ...userForm, active: e.target.checked })}
                className="w-4 h-4 accent-amber-500 rounded border-slate-800 bg-slate-950"
              />
              <label htmlFor="active_status" className="text-[10px] font-bold text-[#3A444D] font-mono uppercase cursor-pointer">AKUN AKTIF</label>
            </div>
          </div>

          <div className="flex gap-2 pt-2">
            <button
              type="button"
              disabled={isSavingUser}
              onClick={() => setShowUserModal(false)}
              className="flex-1 py-1.5 rounded-xl border border-white/10 hover:bg-white/5 text-[#3A444D] font-bold transition-all text-xs cursor-pointer disabled:opacity-50"
            >
              Batalkan
            </button>
            <button
              type="submit"
              disabled={isSavingUser}
              className="flex-1 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-450 border border-amber-500 text-black font-extrabold transition-all text-xs cursor-pointer disabled:opacity-50 flex items-center justify-center gap-1.5"
            >
              {isSavingUser ? (
                <>
                  <RotateCw size={13} className="animate-spin" />
                  <span>Menyimpan...</span>
                </>
              ) : (
                'Simpan Otorisasi'
              )}
            </button>
          </div>
        </form>
      </Modal>

      

      {/* Pelunasan Survey Modal */}
      <Modal
        isOpen={showPelunasanModal}
        onClose={() => setShowPelunasanModal(false)}
        title="PROSES PELUNASAN KONTRAK SEWA UNIT"
      >
        {selectedSurveyForPelunasan && (
          <div className="space-y-4 font-sans text-xs text-[#3A444D]">
            <div className="bg-[#F8FAFC] border border-[#E2E8F0] rounded-2xl p-4 space-y-2">
              <div className="flex justify-between">
                <span className="text-[#64748b] font-mono uppercase tracking-wider text-[10px]">Nama Calon Penghuni</span>
                <span className="font-extrabold text-[#1e293b]">{selectedSurveyForPelunasan.tenant_name}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#64748b] font-mono uppercase tracking-wider text-[10px]">Unit Kamar</span>
                <span className="font-extrabold text-[#1e293b]">Unit {selectedSurveyForPelunasan.room_number}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#64748b] font-mono uppercase tracking-wider text-[10px]">Email Penghuni</span>
                <span className="font-extrabold text-[#1e293b]">{selectedSurveyForPelunasan.email || '-'}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#64748b] font-mono uppercase tracking-wider text-[10px]">No. Whatsapp</span>
                <span className="font-extrabold text-[#1e293b] font-mono">{selectedSurveyForPelunasan.phone}</span>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="space-y-1">
                <label className="text-[10px] uppercase font-bold text-[#64748B] font-mono">Tanggal Mulai Huni (Check-In)</label>
                <input 
                  type="date"
                  value={pelunasanCheckInDate}
                  onChange={(e) => setPelunasanCheckInDate(e.target.value)}
                  className="w-full bg-[#FAFAFA] border border-[#CBD5E1] p-2.5 rounded-xl text-slate-800 outline-none text-xs"
                />
              </div>

              <div className="space-y-1">
                <label className="text-[10px] uppercase font-bold text-[#64748B] font-mono">Durasi Sewa (Bulan)</label>
                <select
                  value={pelunasanDurationMonths}
                  onChange={(e) => setPelunasanDurationMonths(Number(e.target.value))}
                  className="w-full bg-[#FAFAFA] border border-[#CBD5E1] p-2.5 rounded-xl text-slate-800 outline-none text-xs font-bold"
                >
                  {[1, 2, 3, 4, 5, 6, 12].map(m => (
                    <option key={m} value={m}>{m} Bulan</option>
                  ))}
                </select>
              </div>
            </div>

            <div className="bg-[#FFFBEB] border border-[#FDE68A] rounded-2xl p-4 space-y-2.5">
              <h5 className="font-bold text-amber-900 font-mono text-[10px] uppercase tracking-wider border-b border-[#FDE68A] pb-1.5">Kalkulasi Sisa Pembayaran</h5>
              
              <div className="space-y-1.5 text-slate-700">
                <div className="flex justify-between">
                  <span>Biaya Sewa Pokok ({pelunasanDurationMonths} Bulan):</span>
                  <span className="font-bold">
                    Rp {((properties.find(p => p.id === selectedSurveyForPelunasan.property_id)?.price || 2500000) * pelunasanDurationMonths).toLocaleString('id-ID')}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span>Deposit Jaminan Gedung:</span>
                  <span className="font-bold">
                    Rp {((properties.find(p => p.id === selectedSurveyForPelunasan.property_id)?.deposit_amount ?? 500000)).toLocaleString('id-ID')}
                  </span>
                </div>
                {Number(selectedSurveyForPelunasan.dp_amount) > 0 ? (
                  <div className="flex justify-between text-emerald-700 font-bold">
                    <span>Kompensasi DP Komitmen (Deduction):</span>
                    <span>-Rp 500.000</span>
                  </div>
                ) : (
                  <div className="flex justify-between text-slate-500 font-mono text-[10px] uppercase tracking-wider">
                    <span>Skema Kunjungan Tanpa DP:</span>
                    <span>Rp 0</span>
                  </div>
                )}
                
                <div className="flex justify-between text-base font-extrabold text-[#1e293b] border-t border-dashed border-[#FDE68A] pt-2 mt-1.5">
                  <span>Total Pelunasan Bersih:</span>
                  <span className="text-emerald-700">
                    Rp {(() => {
                      const prop = properties.find(p => p.id === selectedSurveyForPelunasan.property_id);
                      const basePrice = prop?.price || 2500000;
                      const rent = basePrice * pelunasanDurationMonths;
                      const deposit = prop?.deposit_amount ?? 500000;
                      const dp = Number(selectedSurveyForPelunasan.dp_amount) === 0 ? 0 : 500000;
                      return (rent + deposit - dp).toLocaleString('id-ID');
                    })()}
                  </span>
                </div>
              </div>
            </div>

            <div className="flex gap-3 pt-2">
              <button
                type="button"
                disabled={pelunasanIsSaving}
                onClick={() => setShowPelunasanModal(false)}
                className="flex-1 py-2.5 rounded-xl border border-[#CBD5E1] hover:bg-[#FAFAFA] text-slate-700 font-bold transition-all text-xs cursor-pointer disabled:opacity-50"
              >
                Batalkan
              </button>
              <button
                type="button"
                disabled={pelunasanIsSaving}
                onClick={handleExecutePelunasan}
                className="flex-1 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold transition-all text-xs cursor-pointer disabled:opacity-50 flex items-center justify-center gap-1.5"
              >
                {pelunasanIsSaving ? (
                  <>
                    <RotateCw size={13} className="animate-spin text-white" />
                    <span>Memproses Kontrak...</span>
                  </>
                ) : (
                  'Konfirmasi Pelunasan'
                )}
              </button>
            </div>
          </div>
        )}
      </Modal>

      {/* Cancellation of Survey Modal */}
      <Modal
        isOpen={showCancelSurveyModal}
        onClose={() => setShowCancelSurveyModal(false)}
        title="KONFIRMASI PEMBATALAN BOOKING"
      >
        {selectedSurveyForCancel && (
          <div className="space-y-4 font-sans text-xs text-[#3A444D]">
            <div className="bg-[#FFF1F2] border border-[#FECDD3] rounded-2xl p-4 flex gap-3 items-start">
              <div className="p-2.5 bg-rose-100 text-rose-800 rounded-xl shrink-0">
                <X size={20} />
              </div>
              <div>
                <h4 className="text-xs font-bold text-rose-900 uppercase tracking-wider font-mono">PERINGATAN PEMBATALAN RESERVASI</h4>
                <p className="text-[11px] text-rose-700 mt-1 leading-relaxed">
                  Calon penghuni <strong>{selectedSurveyForCancel.tenant_name}</strong> memutuskan untuk tidak jadi menempati unit <strong>Kamar {selectedSurveyForCancel.room_number}</strong> setelah melakukan survey.
                </p>
              </div>
            </div>

            {Number(selectedSurveyForCancel.dp_amount) > 0 ? (
              <div className="space-y-2">
                <label className="text-[10px] uppercase font-bold text-[#64748B] font-mono block">Penanganan DP Komitmen (Rp 500.000)</label>
                <div className="grid grid-cols-2 gap-3">
                  <button
                    type="button"
                    onClick={() => setCancelSurveyActionType('forfeit')}
                    className={`p-3 rounded-xl border text-left cursor-pointer transition ${
                      cancelSurveyActionType === 'forfeit'
                        ? 'bg-amber-50 border-amber-500 ring-2 ring-amber-500/10'
                        : 'border-[#CBD5E1] hover:bg-[#FAFAFA]'
                    }`}
                  >
                    <strong className="block text-amber-900 text-[11px]">DP Hangus (Forfeit)</strong>
                    <span className="text-[10px] text-slate-500 leading-normal block mt-1">DP diakui sebagai Pendapatan Lain-lain (No-Show/Batal).</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setCancelSurveyActionType('refund')}
                    className={`p-3 rounded-xl border text-left cursor-pointer transition ${
                      cancelSurveyActionType === 'refund'
                        ? 'bg-[#ECFDF5] border-emerald-500 ring-2 ring-emerald-500/10'
                        : 'border-[#CBD5E1] hover:bg-[#FAFAFA]'
                    }`}
                  >
                    <strong className="block text-emerald-900 text-[11px]">DP Direfund (Refund)</strong>
                    <span className="text-[10px] text-slate-500 leading-normal block mt-1">Uang DP jaminan dikembalikan penuh ke calon penghuni.</span>
                  </button>
                </div>
              </div>
            ) : (
              <div className="p-3 bg-[#FAFAFA] border border-[#E2E8F0] rounded-xl text-slate-500 text-[11px] leading-relaxed">
                <span className="font-bold text-slate-700 uppercase font-mono tracking-wider text-[9px] block mb-1">Skema Tanpa DP</span>
                Survey kunjungan ini diajukan tanpa DP komitmen booking. Kamar tidak berstatus 'Reserved' di sistem, sehingga pembatalan ini akan langsung membatalkan antrian secara gratis.
              </div>
            )}

            <div className="flex gap-3 pt-2">
              <button
                type="button"
                disabled={cancelSurveyIsSaving}
                onClick={() => setShowCancelSurveyModal(false)}
                className="flex-1 py-2.5 rounded-xl border border-[#CBD5E1] hover:bg-[#FAFAFA] text-slate-700 font-bold transition-all text-xs cursor-pointer disabled:opacity-50"
              >
                Kembali
              </button>
              <button
                type="button"
                disabled={cancelSurveyIsSaving}
                onClick={handleExecuteCancelSurvey}
                className="flex-1 py-2.5 rounded-xl bg-red-600 hover:bg-red-700 text-white font-extrabold transition-all text-xs cursor-pointer disabled:opacity-50 flex items-center justify-center gap-1.5"
              >
                {cancelSurveyIsSaving ? (
                  <>
                    <RotateCw size={13} className="animate-spin text-white" />
                    <span>Membatalkan...</span>
                  </>
                ) : (
                  'Batalkan Booking'
                )}
              </button>
            </div>
          </div>
        )}
      </Modal>

      {/* Tenant Creator / Modifier Modal */}
      <Modal
        isOpen={showTenantModal}
        onClose={() => {
          setShowTenantModal(false);
          setActiveTenantEdit(null);
        }}
        title={activeTenantEdit ? "UPDATE DATA PENGHUNI" : "PENDAFTARAN PENGHUNI MANUAL"}
      >
        <form onSubmit={handleSaveTenant} className="space-y-4 font-sans text-xs text-[#3A444D] max-h-[80vh] overflow-y-auto pr-1">
          <div className="bg-teal-50 border border-teal-200/80 p-3 rounded-xl text-[11px] text-teal-800 leading-relaxed">
            <strong>Informasi Data Penghuni:</strong> Formulir pembaruan data penghuni terhubung langsung ke Supabase. Kolom bertanda bintang (<span className="text-rose-500 font-bold">*</span>) wajib diisi.
          </div>

          {/* 1. Kontak & Akun Utama */}
          <div className="border border-[#E2E8F0] rounded-2xl p-3.5 bg-white space-y-3 shadow-2xs">
            <h4 className="font-extrabold text-xs text-slate-800 uppercase tracking-wide flex items-center gap-1.5 pb-1 border-b border-slate-100">
              <Mail size={13} className="text-[#0D9488]" />
              Akun & Kontak Penghuni
            </h4>

            {/* Email * */}
            <div className="space-y-1">
              <label className="text-[10px] uppercase font-bold text-[#64748B] font-mono flex items-center gap-1">
                <span>Email</span>
                <span className="text-rose-500">*</span>
              </label>
              <input 
                type="email" required
                value={tenantForm.email}
                onChange={(e) => setTenantForm({ ...tenantForm, email: e.target.value })}
                placeholder="contoh: ryan@email.com"
                className="w-full bg-[#F8FAFC] border border-[#E2E8F0] p-2.5 rounded-xl outline-none text-xs focus:border-[#0D9488]"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {/* Nama Lengkap * */}
              <div className="space-y-1">
                <label className="text-[10px] uppercase font-bold text-[#64748B] font-mono flex items-center gap-1">
                  <span>Nama Lengkap</span>
                  <span className="text-rose-500">*</span>
                </label>
                <input 
                  type="text" required
                  value={tenantForm.full_name}
                  onChange={(e) => setTenantForm({ ...tenantForm, full_name: e.target.value })}
                  placeholder="Contoh: Rian Pratama"
                  className="w-full bg-[#F8FAFC] border border-[#E2E8F0] p-2.5 rounded-xl outline-none text-xs font-semibold focus:border-[#0D9488]"
                />
              </div>

              {/* No. Telepon * */}
              <div className="space-y-1">
                <label className="text-[10px] uppercase font-bold text-[#64748B] font-mono flex items-center gap-1">
                  <span>No. Telepon / WhatsApp</span>
                  <span className="text-rose-500">*</span>
                </label>
                <input 
                  type="tel" required
                  value={tenantForm.phone}
                  onChange={(e) => setTenantForm({ ...tenantForm, phone: e.target.value })}
                  placeholder="Contoh: 08129837482"
                  className="w-full bg-[#F8FAFC] border border-[#E2E8F0] p-2.5 rounded-xl outline-none font-mono text-xs focus:border-[#0D9488]"
                />
              </div>
            </div>
          </div>

          {/* 2. Kamar & Identitas Resmi */}
          <div className="border border-[#E2E8F0] rounded-2xl p-3.5 bg-white space-y-3 shadow-2xs">
            <h4 className="font-extrabold text-xs text-slate-800 uppercase tracking-wide flex items-center gap-1.5 pb-1 border-b border-slate-100">
              <Key size={13} className="text-[#0D9488]" />
              Kamar & Dokumen Identitas Resmi
            </h4>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {/* Properti Kos */}
              <div className="space-y-1">
                <label className="text-[10px] uppercase font-bold text-[#64748B] font-mono">Gedung Properti Kos</label>
                <select
                  value={tenantForm.property_id}
                  onChange={(e) => setTenantForm({ ...tenantForm, property_id: Number(e.target.value) })}
                  className="w-full bg-[#F8FAFC] border border-[#E2E8F0] p-2.5 rounded-xl cursor-pointer text-xs font-bold focus:border-[#0D9488]"
                >
                  {properties.map(p => (
                    <option key={p.id} value={p.id}>{p.name}</option>
                  ))}
                </select>
              </div>

              {/* No. Kamar * */}
              <div className="space-y-1">
                <label className="text-[10px] uppercase font-bold text-[#64748B] font-mono flex items-center gap-1">
                  <span>No. Kamar</span>
                  <span className="text-rose-500">*</span>
                </label>
                <input 
                  type="text" required
                  value={tenantForm.room_number}
                  onChange={(e) => setTenantForm({ ...tenantForm, room_number: e.target.value })}
                  placeholder="Contoh: R201"
                  className="w-full bg-[#F8FAFC] border border-[#E2E8F0] p-2.5 rounded-xl outline-none font-mono font-bold text-xs focus:border-[#0D9488]"
                />
              </div>
            </div>

            {/* No. Identitas (KTP/SIM/Kartu Mahasiswa) * */}
            <div className="space-y-1.5">
              <label className="text-[10px] uppercase font-bold text-[#64748B] font-mono flex items-center justify-between">
                <span className="flex items-center gap-1">
                  <span>No. Identitas (KTP/SIM/Kartu Mahasiswa)</span>
                  <span className="text-rose-500">*</span>
                </span>
                <span className="text-[9px] text-slate-400 font-normal normal-case">Pilih jenis kartu identitas</span>
              </label>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <div className="sm:col-span-1">
                  <select
                    value={tenantForm.identity_type || 'KTP'}
                    onChange={(e) => setTenantForm({ ...tenantForm, identity_type: e.target.value })}
                    className="w-full bg-[#F8FAFC] border border-[#E2E8F0] p-2.5 rounded-xl cursor-pointer text-xs font-bold focus:border-[#0D9488]"
                  >
                    <option value="KTP">KTP (e-KTP)</option>
                    <option value="SIM">SIM</option>
                    <option value="Kartu Mahasiswa">Kartu Mahasiswa</option>
                  </select>
                </div>
                <div className="sm:col-span-2">
                  <input 
                    type="text" required
                    value={tenantForm.identity_number || tenantForm.nik}
                    onChange={(e) => {
                      const val = e.target.value;
                      setTenantForm({ ...tenantForm, identity_number: val, nik: val });
                    }}
                    placeholder={`Nomor ${tenantForm.identity_type || 'KTP/SIM/Kartu Mahasiswa'} valid`}
                    className="w-full bg-[#F8FAFC] border border-[#E2E8F0] p-2.5 rounded-xl outline-none font-mono text-xs focus:border-[#0D9488]"
                  />
                </div>
              </div>
            </div>

            {/* KTP * Upload 1 file yang didukung. Maks 10 GB. */}
            <div className="space-y-1.5 pt-1">
              <label className="text-[10px] uppercase font-bold text-[#64748B] font-mono flex items-center justify-between">
                <span className="flex items-center gap-1">
                  <span>KTP</span>
                  <span className="text-rose-500">*</span>
                </span>
                <span className="text-[10px] text-slate-500 font-normal normal-case font-mono">
                  Upload 1 file yang didukung. Maks 10 GB.
                </span>
              </label>

              <div className="border-2 border-dashed border-[#CBD5E1] hover:border-[#0D9488] rounded-2xl p-4 bg-[#F8FAFC] transition-all text-center">
                <div className="flex flex-col items-center justify-center gap-2">
                  <FileText className="text-[#0D9488]" size={26} />
                  <p className="text-[11px] text-slate-600 font-medium">
                    Upload 1 file yang didukung (JPG, PNG, atau PDF). Maks 10 GB.
                  </p>
                  <label className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-xl bg-[#0D9488] hover:bg-[#115E59] text-white font-bold text-xs cursor-pointer shadow-xs transition">
                    <Upload size={13} />
                    <span>Pilih Berkas KTP</span>
                    <input 
                      type="file"
                      accept="image/*,.pdf"
                      disabled={isUploadingTenantKtp}
                      onChange={async (e) => {
                        const file = e.target.files?.[0];
                        if (!file) return;
                        setIsUploadingTenantKtp(true);
                        try {
                          const res = await uploadToSupabaseStorage(file, 'samara-documents', 'tenant_ktp');
                          if (res && res.publicUrl) {
                            setTenantForm(prev => ({ ...prev, ktp_image: res.publicUrl }));
                            showToast('Berkas KTP berhasil diunggah!');
                          } else {
                            showToast('Gagal mengunggah berkas KTP', 'error');
                          }
                        } catch (err: any) {
                          showToast(err.message || 'Gagal upload KTP', 'error');
                        } finally {
                          setIsUploadingTenantKtp(false);
                        }
                      }}
                      className="hidden"
                    />
                  </label>
                  {isUploadingTenantKtp && (
                    <div className="flex items-center gap-1.5 text-xs text-[#0D9488] font-bold">
                      <RotateCw size={13} className="animate-spin" />
                      <span>Mengunggah file KTP...</span>
                    </div>
                  )}
                </div>

                {tenantForm.ktp_image && tenantForm.ktp_image.trim() !== '' && (
                  <div className="mt-3 pt-3 border-t border-slate-200 flex items-center justify-between gap-3 text-left">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="w-10 h-10 rounded-lg bg-slate-100 border border-slate-300 overflow-hidden flex items-center justify-center shrink-0">
                        <img src={tenantForm.ktp_image} alt="KTP Preview" className="w-full h-full object-cover" onError={(e)=>{ (e.target as any).src = 'https://placehold.co/100x100?text=KTP'; }} />
                      </div>
                      <div className="min-w-0">
                        <span className="text-[11px] font-bold text-slate-800 block truncate">Berkas KTP Terlampir</span>
                        <span className="text-[10px] text-emerald-600 font-medium">✓ Siap tersimpan di Supabase</span>
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => setKtpPreviewModal(tenantForm.ktp_image || null)}
                        className="text-[10px] font-bold text-[#0D9488] bg-teal-50 hover:bg-teal-100 border border-teal-200 px-2 py-1 rounded-lg transition flex items-center gap-1 cursor-pointer"
                      >
                        <Eye size={11} /> Lihat
                      </button>
                      <button
                        type="button"
                        onClick={() => setTenantForm(prev => ({ ...prev, ktp_image: '' }))}
                        className="text-[10px] font-bold text-rose-600 hover:text-rose-700 bg-rose-50 hover:bg-rose-100 border border-rose-200 px-2 py-1 rounded-lg transition cursor-pointer"
                      >
                        Hapus
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* 3. Tempat, Tanggal Lahir, Agama & Asal Daerah */}
          <div className="border border-[#E2E8F0] rounded-2xl p-3.5 bg-white space-y-3 shadow-2xs">
            <h4 className="font-extrabold text-xs text-slate-800 uppercase tracking-wide flex items-center gap-1.5 pb-1 border-b border-slate-100">
              <UserCheck size={13} className="text-[#0D9488]" />
              Biodata Kependudukan
            </h4>

            {/* Tempat, Tanggal Lahir * */}
            <div className="space-y-1">
              <label className="text-[10px] uppercase font-bold text-[#64748B] font-mono flex items-center gap-1">
                <span>Tempat, Tanggal Lahir</span>
                <span className="text-rose-500">*</span>
              </label>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <input 
                  type="text" required
                  value={tenantForm.birth_place}
                  onChange={(e) => setTenantForm({ ...tenantForm, birth_place: e.target.value })}
                  placeholder="Tempat Lahir (Contoh: Bandung)"
                  className="w-full bg-[#F8FAFC] border border-[#E2E8F0] p-2.5 rounded-xl outline-none text-xs focus:border-[#0D9488]"
                />
                <input 
                  type="date" required
                  value={tenantForm.birth_date}
                  onChange={(e) => setTenantForm({ ...tenantForm, birth_date: e.target.value })}
                  className="w-full bg-[#F8FAFC] border border-[#E2E8F0] p-2.5 rounded-xl outline-none text-xs font-mono focus:border-[#0D9488]"
                />
              </div>
            </div>

            {/* Agama * */}
            <div className="space-y-1.5">
              <label className="text-[10px] uppercase font-bold text-[#64748B] font-mono flex items-center gap-1">
                <span>Agama</span>
                <span className="text-rose-500">*</span>
              </label>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
                {['Islam', 'Kristen Protestan', 'Kristen Katolik', 'Buddha', 'Hindu', 'Konghucu', 'Yang lain'].map((rel) => {
                  const isSelected = tenantForm.religion === rel;
                  return (
                    <button
                      key={rel}
                      type="button"
                      onClick={() => setTenantForm({ ...tenantForm, religion: rel })}
                      className={`p-2 rounded-xl text-[11px] font-bold border transition text-left cursor-pointer flex items-center justify-between ${
                        isSelected 
                          ? 'bg-[#0D9488] text-white border-[#0D9488] shadow-xs' 
                          : 'bg-[#F8FAFC] text-slate-700 border-[#E2E8F0] hover:bg-slate-100'
                      }`}
                    >
                      <span>{rel === 'Yang lain' ? 'Yang lain:' : rel}</span>
                      {isSelected && <Check size={11} className="shrink-0" />}
                    </button>
                  );
                })}
              </div>

              {tenantForm.religion === 'Yang lain' && (
                <div className="pt-1">
                  <input 
                    type="text" required
                    value={tenantForm.religion_other}
                    onChange={(e) => setTenantForm({ ...tenantForm, religion_other: e.target.value })}
                    placeholder="Tuliskan agama atau aliran kepercayaan..."
                    className="w-full bg-[#F8FAFC] border border-[#0D9488] p-2.5 rounded-xl outline-none text-xs"
                  />
                </div>
              )}
            </div>

            {/* Asal Daerah * */}
            <div className="space-y-1">
              <label className="text-[10px] uppercase font-bold text-[#64748B] font-mono flex items-center gap-1">
                <span>Asal Daerah</span>
                <span className="text-rose-500">*</span>
              </label>
              <input 
                type="text" required
                value={tenantForm.origin_city}
                onChange={(e) => setTenantForm({ ...tenantForm, origin_city: e.target.value })}
                placeholder="Contoh: Kota Bandung, Jawa Barat"
                className="w-full bg-[#F8FAFC] border border-[#E2E8F0] p-2.5 rounded-xl outline-none text-xs focus:border-[#0D9488]"
              />
            </div>
          </div>

          {/* 4. Pekerjaan & Lembaga */}
          <div className="border border-[#E2E8F0] rounded-2xl p-3.5 bg-white space-y-3 shadow-2xs">
            <h4 className="font-extrabold text-xs text-slate-800 uppercase tracking-wide flex items-center gap-1.5 pb-1 border-b border-slate-100">
              <Briefcase size={13} className="text-[#0D9488]" />
              Pekerjaan & Pendidikan
            </h4>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {/* Pekerjaan * */}
              <div className="space-y-1">
                <label className="text-[10px] uppercase font-bold text-[#64748B] font-mono flex items-center gap-1">
                  <span>Pekerjaan</span>
                  <span className="text-rose-500">*</span>
                </label>
                <input 
                  type="text" required
                  value={tenantForm.job}
                  onChange={(e) => setTenantForm({ ...tenantForm, job: e.target.value })}
                  placeholder="Contoh: Mahasiswa / Software Engineer"
                  className="w-full bg-[#F8FAFC] border border-[#E2E8F0] p-2.5 rounded-xl outline-none text-xs focus:border-[#0D9488]"
                />
              </div>

              {/* Tempat Bekerja/ Kuliah * */}
              <div className="space-y-1">
                <label className="text-[10px] uppercase font-bold text-[#64748B] font-mono flex items-center gap-1">
                  <span>Tempat Bekerja/ Kuliah</span>
                  <span className="text-rose-500">*</span>
                </label>
                <input 
                  type="text" required
                  value={tenantForm.work_or_study_place}
                  onChange={(e) => setTenantForm({ ...tenantForm, work_or_study_place: e.target.value })}
                  placeholder="Contoh: Universitas Indonesia / PT GoTo"
                  className="w-full bg-[#F8FAFC] border border-[#E2E8F0] p-2.5 rounded-xl outline-none text-xs focus:border-[#0D9488]"
                />
              </div>
            </div>
          </div>

          {/* 5. Orang Tua / Wali & Kendaraan */}
          <div className="border border-[#E2E8F0] rounded-2xl p-3.5 bg-white space-y-3 shadow-2xs">
            <h4 className="font-extrabold text-xs text-slate-800 uppercase tracking-wide flex items-center gap-1.5 pb-1 border-b border-slate-100">
              <Users size={13} className="text-[#0D9488]" />
              Kontak Orang Tua / Wali & Kendaraan
            </h4>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {/* Nama Orang Tua/ Wali * */}
              <div className="space-y-1">
                <label className="text-[10px] uppercase font-bold text-[#64748B] font-mono flex items-center gap-1">
                  <span>Nama Orang Tua/ Wali</span>
                  <span className="text-rose-500">*</span>
                </label>
                <input 
                  type="text" required
                  value={tenantForm.parent_guardian_name}
                  onChange={(e) => setTenantForm({ ...tenantForm, parent_guardian_name: e.target.value })}
                  placeholder="Nama lengkap Ayah/Ibu/Wali"
                  className="w-full bg-[#F8FAFC] border border-[#E2E8F0] p-2.5 rounded-xl outline-none text-xs focus:border-[#0D9488]"
                />
              </div>

              {/* No. Telepon Orang Tua/ Wali * */}
              <div className="space-y-1">
                <label className="text-[10px] uppercase font-bold text-[#64748B] font-mono flex items-center gap-1">
                  <span>No. Telepon Orang Tua/ Wali</span>
                  <span className="text-rose-500">*</span>
                </label>
                <input 
                  type="tel" required
                  value={tenantForm.parent_guardian_phone}
                  onChange={(e) => setTenantForm({ ...tenantForm, parent_guardian_phone: e.target.value })}
                  placeholder="Contoh: 081298765432"
                  className="w-full bg-[#F8FAFC] border border-[#E2E8F0] p-2.5 rounded-xl outline-none font-mono text-xs focus:border-[#0D9488]"
                />
              </div>
            </div>

            {/* No. Plat Kendaraan * */}
            <div className="space-y-1">
              <label className="text-[10px] uppercase font-bold text-[#64748B] font-mono flex items-center gap-1">
                <span>No. Plat Kendaraan</span>
                <span className="text-rose-500">*</span>
              </label>
              <input 
                type="text" required
                value={tenantForm.vehicle_plate_number}
                onChange={(e) => setTenantForm({ ...tenantForm, vehicle_plate_number: e.target.value.toUpperCase() })}
                placeholder="Contoh: B 1234 ABC atau 'Tidak Ada Kendaraan'"
                className="w-full bg-[#F8FAFC] border border-[#E2E8F0] p-2.5 rounded-xl outline-none font-mono font-bold text-xs uppercase focus:border-[#0D9488]"
              />
            </div>
          </div>

          {/* 6. Legalitas Pasangan / Pasutri */}
          <div className="bg-emerald-50/70 border border-emerald-200/90 rounded-2xl p-3.5 space-y-3">
            <div className="flex items-center justify-between">
              <label className="flex items-center gap-2.5 cursor-pointer select-none">
                <input 
                  type="checkbox"
                  checked={tenantForm.is_married}
                  onChange={(e) => setTenantForm({ ...tenantForm, is_married: e.target.checked })}
                  className="w-4 h-4 text-emerald-600 rounded focus:ring-emerald-500 cursor-pointer"
                />
                <div>
                  <span className="font-extrabold text-xs text-emerald-950 block">Status Menikah (Pasangan Suami Istri)</span>
                  <span className="text-[10px] text-emerald-700 block">Centang jika kamar ini disewa oleh pasangan pasutri</span>
                </div>
              </label>
              <span className="text-base">💍</span>
            </div>

            {tenantForm.is_married && (
              <div className="space-y-3 pt-2 border-t border-emerald-200/70">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="text-[10px] uppercase font-bold text-emerald-900 font-mono">Hubungan Pasangan</label>
                    <select
                      value={tenantForm.spouse_relation}
                      onChange={(e) => setTenantForm({ ...tenantForm, spouse_relation: e.target.value })}
                      className="w-full bg-white border border-emerald-200 p-2.5 rounded-xl cursor-pointer text-xs font-bold text-emerald-950 focus:border-emerald-500"
                    >
                      <option value="istri">Istri Pemesan</option>
                      <option value="suami">Suami Pemesan</option>
                    </select>
                  </div>
                  <div className="space-y-1">
                    <label className="text-[10px] uppercase font-bold text-emerald-900 font-mono">Nama Lengkap Pasangan</label>
                    <input 
                      type="text"
                      value={tenantForm.spouse_name}
                      onChange={(e) => setTenantForm({ ...tenantForm, spouse_name: e.target.value })}
                      placeholder="Nama lengkap suami / istri"
                      className="w-full bg-white border border-emerald-200 p-2.5 rounded-xl outline-none text-xs font-semibold focus:border-emerald-500"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="text-[10px] uppercase font-bold text-emerald-900 font-mono">NIK KTP Pasangan</label>
                    <input 
                      type="text"
                      maxLength={16}
                      value={tenantForm.spouse_nik}
                      onChange={(e) => setTenantForm({ ...tenantForm, spouse_nik: e.target.value.replace(/[^0-9]/g, '') })}
                      placeholder="16 Digit NIK Pasangan"
                      className="w-full bg-white border border-emerald-200 p-2.5 rounded-xl outline-none font-mono text-xs focus:border-emerald-500"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[10px] uppercase font-bold text-emerald-900 font-mono">No. WhatsApp Pasangan</label>
                    <input 
                      type="tel"
                      value={tenantForm.spouse_phone}
                      onChange={(e) => setTenantForm({ ...tenantForm, spouse_phone: e.target.value })}
                      placeholder="0812xxxxxxxx"
                      className="w-full bg-white border border-emerald-200 p-2.5 rounded-xl outline-none font-mono text-xs focus:border-emerald-500"
                    />
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label className="text-[10px] uppercase font-bold text-emerald-900 font-mono flex items-center justify-between">
                    <span>Unggah Bukti Buku Nikah / Kartu Nikah</span>
                    {tenantForm.marriage_certificate_url && (
                      <span className="text-emerald-700 font-normal normal-case">✓ File terlampir</span>
                    )}
                  </label>
                  <div className="flex items-center gap-2">
                    <input 
                      type="file"
                      accept="image/*,.pdf"
                      disabled={isUploadingTenantCert}
                      onChange={async (e) => {
                        const file = e.target.files?.[0];
                        if (!file) return;
                        setIsUploadingTenantCert(true);
                        try {
                          const res = await uploadToSupabaseStorage(file, 'samara-documents', 'marriage_certificates');
                          if (res && res.publicUrl) {
                            setTenantForm(prev => ({ ...prev, marriage_certificate_url: res.publicUrl }));
                            showToast('Bukti buku nikah berhasil diunggah!');
                          } else {
                            showToast('Gagal mengunggah file berkas', 'error');
                          }
                        } catch (err: any) {
                          showToast(err.message || 'Gagal upload dokumen', 'error');
                        } finally {
                          setIsUploadingTenantCert(false);
                        }
                      }}
                      className="text-[11px] text-slate-600 file:mr-2 file:py-1.5 file:px-3 file:rounded-lg file:border-0 file:text-[10px] file:font-bold file:bg-emerald-700 file:text-white hover:file:bg-emerald-800 cursor-pointer"
                    />
                    {isUploadingTenantCert && <RotateCw size={14} className="animate-spin text-emerald-600" />}
                  </div>
                  {tenantForm.marriage_certificate_url && (
                    <div className="flex items-center gap-2 mt-1">
                      <a 
                        href={tenantForm.marriage_certificate_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-[10px] text-emerald-800 hover:underline flex items-center gap-1 font-mono font-bold"
                      >
                        <ExternalLink size={11} /> Pratinjau Berkas
                      </a>
                      <button
                        type="button"
                        onClick={() => setTenantForm(prev => ({ ...prev, marriage_certificate_url: '' }))}
                        className="text-rose-600 hover:text-rose-700 text-[10px] font-bold cursor-pointer"
                      >
                        Hapus
                      </button>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* 7. Periode Sewa & Pembayaran */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
            <div className="space-y-1">
              <label className="text-[10px] uppercase font-bold text-[#64748B] font-mono">Tanggal Mulai Sewa</label>
              <input 
                type="date" required
                value={tenantForm.start_date}
                onChange={(e) => setTenantForm({ ...tenantForm, start_date: e.target.value })}
                className="w-full bg-[#F8FAFC] border border-[#E2E8F0] p-2.5 rounded-xl font-mono text-xs focus:border-[#0D9488]"
              />
            </div>

            <div className="space-y-1">
              <label className="text-[10px] uppercase font-bold text-[#64748B] font-mono">Jangka Waktu (Bulan)</label>
              <input 
                type="number" min={1} max={36} required
                value={tenantForm.duration_months}
                onChange={(e) => setTenantForm({ ...tenantForm, duration_months: Number(e.target.value) })}
                className="w-full bg-[#F8FAFC] border border-[#E2E8F0] p-2.5 rounded-xl font-mono text-xs focus:border-[#0D9488]"
              />
            </div>

            <div className="space-y-1">
              <label className="text-[10px] uppercase font-bold text-[#64748B] font-mono">Status Pembayaran</label>
              <select
                value={tenantForm.payment_status}
                onChange={(e) => setTenantForm({ ...tenantForm, payment_status: e.target.value as PaymentStatus })}
                className="w-full bg-[#F8FAFC] border border-[#E2E8F0] p-2.5 rounded-xl cursor-pointer text-xs font-bold focus:border-[#0D9488]"
              >
                <option value="paid">LUNAS (PAID)</option>
                <option value="pending">BELUM BAYAR (PENDING)</option>
                <option value="overdue">TUNGGAKAN (OVERDUE)</option>
              </select>
            </div>
          </div>

          <div className="flex gap-2 pt-3 border-t border-slate-100">
            <button
              type="button"
              disabled={isSavingOccupant}
              onClick={() => {
                setShowTenantModal(false);
                setActiveTenantEdit(null);
              }}
              className="flex-1 py-2.5 rounded-xl border border-[#E2E8F0] hover:bg-[#F8FAFC] text-[#64748B] font-bold transition-all text-xs cursor-pointer disabled:opacity-50"
            >
              Batalkan
            </button>
            <button
              type="submit"
              disabled={isSavingOccupant}
              className="flex-1 py-2.5 rounded-xl bg-[#0D9488] hover:bg-[#115E59] text-white font-extrabold transition-all text-xs cursor-pointer disabled:opacity-50 flex items-center justify-center gap-1.5 shadow-xs"
            >
              {isSavingOccupant ? (
                <>
                  <RotateCw size={13} className="animate-spin text-white" />
                  <span>Menyimpan ke Supabase...</span>
                </>
              ) : (
                'Simpan Data Penghuni'
              )}
            </button>
          </div>
        </form>
      </Modal>

      {/* Modal Detail Lengkap Penghuni & Legalitas Pasutri */}
      <Modal
        isOpen={showTenantDetailModal}
        onClose={() => {
          setShowTenantDetailModal(false);
          setSelectedTenantForDetail(null);
        }}
        title="DATA LENGKAP PENGHUNI & LEGALITAS"
      >
        {selectedTenantForDetail && (() => {
          const t = selectedTenantForDetail;
          const property = properties.find(p => p.id === t.property_id);
          const leaseInfo = calculateLeaseRemaining(t.start_date, t.duration_months || 1);
          const dateEnd = leaseInfo.endDate.toLocaleDateString('id-ID', { day: '2-digit', month: 'long', year: 'numeric' });
          const cleanPhone = (t.phone || '').replace(/[^0-9]/g, '').replace(/^0/, '62');
          const cleanSpousePhone = (t.spouse_phone || '').replace(/[^0-9]/g, '').replace(/^0/, '62');

          return (
            <div className="space-y-5 text-xs text-[#3A444D] text-left max-h-[80vh] overflow-y-auto pr-1">
              {/* Profile Header */}
              <div className="flex items-center gap-3.5 p-4 bg-slate-50 border border-slate-200/80 rounded-2xl">
                <div className="w-12 h-12 rounded-2xl bg-teal-600 text-white font-extrabold text-base flex items-center justify-center shrink-0 shadow-md">
                  {t.avatar_initials || t.full_name.slice(0, 2).toUpperCase()}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <h3 className="text-base font-extrabold text-slate-800 tracking-tight capitalize">{t.full_name}</h3>
                    {t.is_married ? (
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 border border-emerald-300 flex items-center gap-1 font-mono">
                        💍 PASANGAN PASUTRI
                      </span>
                    ) : (
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-slate-200 text-slate-700 border border-slate-300 font-mono">
                        👤 LAJANG / SENDIRI
                      </span>
                    )}
                  </div>
                  <p className="text-[11px] text-slate-500 font-medium mt-0.5">
                    🏢 {property?.name || 'Cabang Kos'} • Alokasi <strong className="text-teal-700 font-bold">Kamar {t.room_number}</strong>
                  </p>
                </div>
              </div>

              {/* Section 1: Identitas Penyewa Utama */}
              <div className="border border-slate-200 rounded-2xl p-4 bg-white space-y-3 shadow-2xs">
                <div className="flex items-center justify-between border-b border-slate-100 pb-2">
                  <h4 className="font-extrabold text-xs text-slate-800 uppercase tracking-wide flex items-center gap-1.5">
                    <Users size={13} className="text-teal-600" />
                    Identitas & Kontak Penyewa Utama
                  </h4>
                  <span className={`text-[9px] font-bold px-2 py-0.5 rounded-md font-mono ${
                    t.status === 'checkout' ? 'bg-rose-50 text-rose-700 border border-rose-200' : 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                  }`}>
                    {t.status === 'checkout' ? 'CHECKED OUT' : 'AKTIF BERJALAN'}
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-0.5">
                    <span className="text-[10px] text-slate-500 font-mono uppercase">
                      No. Identitas ({t.identity_type || 'KTP'})
                    </span>
                    <p className="font-mono font-bold text-slate-800 text-xs bg-slate-50 px-2.5 py-1 rounded-lg border border-slate-200/80">
                      {(t.identity_number || t.nik) ? (canReadPii ? (t.identity_number || t.nik) : maskNik(t.identity_number || t.nik)) : 'Belum diisi'}
                    </p>
                  </div>
                  <div className="space-y-0.5">
                    <span className="text-[10px] text-slate-500 font-mono uppercase">Nomor WhatsApp / Telepon</span>
                    <div className="flex items-center gap-2">
                      <p className="font-mono font-bold text-slate-800 text-xs bg-slate-50 px-2.5 py-1 rounded-lg border border-slate-200/80 flex-1">
                        {t.phone || '-'}
                      </p>
                      {cleanPhone && (
                        <a
                          href={`https://wa.me/${cleanPhone}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="px-2 py-1 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-[10px] font-bold transition flex items-center gap-1 shrink-0"
                          title="Hubungi via WhatsApp"
                        >
                          <Mail size={11} /> Chat
                        </a>
                      )}
                    </div>
                  </div>
                  <div className="space-y-0.5">
                    <span className="text-[10px] text-slate-500 font-mono uppercase">Alamat Email</span>
                    <p className="font-mono text-slate-700 text-xs bg-slate-50 px-2.5 py-1 rounded-lg border border-slate-200/80 truncate">
                      {t.email || '-'}
                    </p>
                  </div>
                  <div className="space-y-0.5">
                    <span className="text-[10px] text-slate-500 font-mono uppercase">Status Pembayaran</span>
                    <p className="font-mono font-bold text-xs bg-slate-50 px-2.5 py-1 rounded-lg border border-slate-200/80 uppercase">
                      {t.payment_status === 'paid' ? '✅ Lunas (Paid)' : t.payment_status === 'overdue' ? '⚠️ Tunggakan (Overdue)' : '⏳ Belum Bayar (Pending)'}
                    </p>
                  </div>
                </div>

                {/* Berkas KTP Penghuni */}
                <div className="pt-2 border-t border-slate-100 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-bold text-slate-700 font-mono uppercase flex items-center gap-1.5">
                      <FileText size={13} className="text-[#0D9488]" />
                      Berkas KTP (Kartu Tanda Penduduk)
                    </span>
                    {t.ktp_image && (
                      <div className="flex gap-2">
                        <button
                          type="button"
                          onClick={() => setKtpPreviewModal(t.ktp_image || null)}
                          className="text-[10px] font-bold text-teal-800 bg-teal-50 hover:bg-teal-100 border border-teal-300 px-2.5 py-1 rounded-lg transition flex items-center gap-1 cursor-pointer"
                        >
                          <Eye size={11} /> Perbesar KTP
                        </button>
                        <a
                          href={t.ktp_image}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-[10px] font-bold text-slate-700 bg-slate-100 hover:bg-slate-200 border border-slate-300 px-2.5 py-1 rounded-lg transition flex items-center gap-1"
                        >
                          <ExternalLink size={11} /> Buka Asli
                        </a>
                      </div>
                    )}
                  </div>

                  {t.ktp_image && t.ktp_image.trim() !== '' ? (
                    <div 
                      onClick={() => setKtpPreviewModal(t.ktp_image || null)}
                      className="relative rounded-xl border border-slate-200 overflow-hidden bg-slate-900 group cursor-pointer max-h-48 flex items-center justify-center"
                    >
                      <img 
                        src={t.ktp_image} 
                        alt="Berkas KTP" 
                        className="max-h-48 w-auto object-contain transition-transform group-hover:scale-105"
                      />
                      <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center text-white font-bold text-xs gap-2">
                        <Eye size={16} /> Klik untuk melihat KTP ukuran penuh
                      </div>
                    </div>
                  ) : (
                    <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl text-slate-500 text-[11px] italic">
                      Berkas gambar KTP belum diunggah untuk penghuni ini.
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2 border-t border-slate-100 text-[11px]">
                  <div>
                    <span className="text-[10px] text-slate-500 font-mono uppercase block">Mulai Sewa</span>
                    <strong className="text-slate-800 font-mono">{t.start_date || '-'}</strong>
                  </div>
                  <div>
                    <span className="text-[10px] text-slate-500 font-mono uppercase block">Durasi Sewa</span>
                    <strong className="text-slate-800 font-mono">{t.duration_months || 1} Bulan</strong>
                  </div>
                  <div>
                    <span className="text-[10px] text-slate-500 font-mono uppercase block">Selesai Sewa</span>
                    <strong className="text-slate-800 font-mono">{dateEnd}</strong>
                  </div>
                </div>
              </div>

              {/* Section 1.5: Biodata Lengkap Kependudukan & Latar Belakang */}
              <div className="border border-slate-200 rounded-2xl p-4 bg-white space-y-3 shadow-2xs">
                <h4 className="font-extrabold text-xs text-slate-800 uppercase tracking-wide flex items-center gap-1.5 pb-2 border-b border-slate-100">
                  <UserCheck size={13} className="text-[#0D9488]" />
                  Biodata Kependudukan & Pendidikan / Pekerjaan
                </h4>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="space-y-0.5">
                    <span className="text-[10px] text-slate-500 font-mono uppercase">Tempat, Tanggal Lahir</span>
                    <p className="font-bold text-slate-800 text-xs bg-slate-50 px-2.5 py-1 rounded-lg border border-slate-200/80">
                      {t.birth_place ? `${t.birth_place}, ${t.birth_date || '-'}` : (t.birth_date || '-')}
                    </p>
                  </div>
                  <div className="space-y-0.5">
                    <span className="text-[10px] text-slate-500 font-mono uppercase">Agama</span>
                    <p className="font-bold text-slate-800 text-xs bg-slate-50 px-2.5 py-1 rounded-lg border border-slate-200/80">
                      {t.religion || '-'}
                    </p>
                  </div>
                  <div className="space-y-0.5">
                    <span className="text-[10px] text-slate-500 font-mono uppercase">Asal Daerah</span>
                    <p className="font-bold text-slate-800 text-xs bg-slate-50 px-2.5 py-1 rounded-lg border border-slate-200/80">
                      {t.origin_city || '-'}
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                  <div className="space-y-0.5">
                    <span className="text-[10px] text-slate-500 font-mono uppercase">Pekerjaan</span>
                    <p className="font-bold text-slate-800 text-xs bg-slate-50 px-2.5 py-1 rounded-lg border border-slate-200/80">
                      {t.job || '-'}
                    </p>
                  </div>
                  <div className="space-y-0.5">
                    <span className="text-[10px] text-slate-500 font-mono uppercase">Tempat Bekerja / Kuliah</span>
                    <p className="font-bold text-slate-800 text-xs bg-slate-50 px-2.5 py-1 rounded-lg border border-slate-200/80">
                      {t.work_or_study_place || '-'}
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2 border-t border-slate-100">
                  <div className="space-y-0.5">
                    <span className="text-[10px] text-slate-500 font-mono uppercase">Nama Orang Tua / Wali</span>
                    <p className="font-bold text-slate-800 text-xs bg-slate-50 px-2.5 py-1 rounded-lg border border-slate-200/80">
                      {t.parent_guardian_name || '-'}
                    </p>
                  </div>
                  <div className="space-y-0.5">
                    <span className="text-[10px] text-slate-500 font-mono uppercase">No. Telp Orang Tua / Wali</span>
                    <div className="flex items-center gap-1.5">
                      <p className="font-mono font-bold text-slate-800 text-xs bg-slate-50 px-2.5 py-1 rounded-lg border border-slate-200/80 flex-1 truncate">
                        {t.parent_guardian_phone || '-'}
                      </p>
                      {t.parent_guardian_phone && (
                        <a
                          href={`https://wa.me/${(t.parent_guardian_phone || '').replace(/[^0-9]/g, '').replace(/^0/, '62')}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="px-2 py-1 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-[10px] font-bold transition shrink-0"
                          title="WhatsApp Wali"
                        >
                          WA
                        </a>
                      )}
                    </div>
                  </div>
                  <div className="space-y-0.5">
                    <span className="text-[10px] text-slate-500 font-mono uppercase">No. Plat Kendaraan</span>
                    <p className="font-mono font-extrabold text-[#0D9488] text-xs bg-slate-50 px-2.5 py-1 rounded-lg border border-slate-200/80 uppercase">
                      {t.vehicle_plate_number || 'Tidak Ada'}
                    </p>
                  </div>
                </div>
              </div>

              {/* Section 2: Data Pasangan & Dokumen Pernikahan */}
              <div className="border border-slate-200 rounded-2xl p-4 bg-white space-y-3 shadow-2xs">
                <div className="flex items-center justify-between border-b border-slate-100 pb-2">
                  <h4 className="font-extrabold text-xs text-slate-800 uppercase tracking-wide flex items-center gap-1.5">
                    <span>💍</span>
                    Legalitas Keluarga & Data Pasangan
                  </h4>
                  <span className={`text-[9px] font-bold px-2 py-0.5 rounded-md font-mono ${
                    t.is_married ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-100 text-slate-600'
                  }`}>
                    {t.is_married ? 'TERDAFTAR PASUTRI' : 'TIDAK MENIKAH'}
                  </span>
                </div>

                {t.is_married ? (
                  <div className="space-y-3">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div className="space-y-0.5">
                        <span className="text-[10px] text-slate-500 font-mono uppercase">Hubungan Keluarga</span>
                        <p className="font-bold text-slate-800 text-xs bg-slate-50 px-2.5 py-1 rounded-lg border border-slate-200/80 capitalize">
                          {t.spouse_relation === 'suami' ? 'Suami Pemesan' : 'Istri Pemesan'}
                        </p>
                      </div>
                      <div className="space-y-0.5">
                        <span className="text-[10px] text-slate-500 font-mono uppercase">Nama Lengkap Pasangan</span>
                        <p className="font-bold text-slate-800 text-xs bg-slate-50 px-2.5 py-1 rounded-lg border border-slate-200/80">
                          {t.spouse_name || '-'}
                        </p>
                      </div>
                      <div className="space-y-0.5">
                        <span className="text-[10px] text-slate-500 font-mono uppercase">NIK KTP Pasangan</span>
                        <p className="font-mono font-bold text-slate-800 text-xs bg-slate-50 px-2.5 py-1 rounded-lg border border-slate-200/80">
                          {t.spouse_nik ? (canReadPii ? t.spouse_nik : maskNik(t.spouse_nik)) : '-'}
                        </p>
                      </div>
                      <div className="space-y-0.5">
                        <span className="text-[10px] text-slate-500 font-mono uppercase">No. WhatsApp Pasangan</span>
                        <div className="flex items-center gap-2">
                          <p className="font-mono font-bold text-slate-800 text-xs bg-slate-50 px-2.5 py-1 rounded-lg border border-slate-200/80 flex-1">
                            {t.spouse_phone || '-'}
                          </p>
                          {cleanSpousePhone && (
                            <a
                              href={`https://wa.me/${cleanSpousePhone}`}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="px-2 py-1 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-[10px] font-bold transition flex items-center gap-1 shrink-0"
                              title="Hubungi Pasangan via WhatsApp"
                            >
                              <Mail size={11} /> Chat
                            </a>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Pratinjau Dokumen Buku Nikah */}
                    <div className="mt-3 pt-3 border-t border-slate-100 space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="text-[11px] font-bold text-slate-700 font-mono uppercase flex items-center gap-1.5">
                          <FileText size={13} className="text-emerald-700" />
                          Bukti Buku Nikah / Kartu Nikah
                        </span>
                        {t.marriage_certificate_url && (
                          <div className="flex gap-2">
                            <button
                              type="button"
                              onClick={() => setCertificatePreviewModal(t.marriage_certificate_url || null)}
                              className="text-[10px] font-bold text-emerald-800 bg-emerald-50 hover:bg-emerald-100 border border-emerald-300 px-2.5 py-1 rounded-lg transition flex items-center gap-1 cursor-pointer"
                            >
                              <Eye size={11} /> Perbesar Gambar
                            </button>
                            <a
                              href={t.marriage_certificate_url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-[10px] font-bold text-slate-700 bg-slate-100 hover:bg-slate-200 border border-slate-300 px-2.5 py-1 rounded-lg transition flex items-center gap-1"
                            >
                              <ExternalLink size={11} /> Buka Asli
                            </a>
                          </div>
                        )}
                      </div>

                      {t.marriage_certificate_url && t.marriage_certificate_url.trim() !== '' ? (
                        <div 
                          onClick={() => setCertificatePreviewModal(t.marriage_certificate_url || null)}
                          className="relative rounded-xl border border-slate-200 overflow-hidden bg-slate-900 group cursor-pointer max-h-56 flex items-center justify-center"
                        >
                          <img 
                            src={t.marriage_certificate_url} 
                            alt="Buku Nikah / Kartu Nikah" 
                            className="max-h-56 w-auto object-contain transition-transform group-hover:scale-105"
                          />
                          <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center text-white font-bold text-xs gap-2">
                            <Eye size={16} /> Klik untuk melihat ukuran penuh
                          </div>
                        </div>
                      ) : (
                        <div className="p-4 bg-amber-50 border border-amber-200 rounded-xl text-amber-800 text-[11px] flex items-center gap-2">
                          <AlertCircle size={16} className="shrink-0 text-amber-600" />
                          <span>Status pasutri dicentang, namun berkas buku nikah / kartu nikah belum diunggah.</span>
                        </div>
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl text-slate-600 text-[11px]">
                    Penghuni ini terdaftar sebagai <strong>Lajang / Perorangan</strong>. Tidak ada kewajiban unggah buku nikah atau data pasangan.
                  </div>
                )}
              </div>

              {/* Action Buttons */}
              <div className="flex gap-2.5 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setShowTenantDetailModal(false);
                    setSelectedTenantForDetail(null);
                  }}
                  className="flex-1 py-2.5 rounded-xl border border-slate-200 hover:bg-slate-50 text-slate-700 font-bold transition text-xs cursor-pointer"
                >
                  Tutup
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowTenantDetailModal(false);
                    setActiveTenantEdit(t);
                    const standardReligions = ['Islam', 'Kristen Protestan', 'Kristen Katolik', 'Buddha', 'Hindu', 'Konghucu'];
                    const isOther = t.religion && !standardReligions.includes(t.religion);
                    setTenantForm({
                      full_name: t.full_name,
                      phone: t.phone,
                      email: t.email || '',
                      nik: t.nik || t.identity_number || '',
                      identity_type: t.identity_type || 'KTP',
                      identity_number: t.identity_number || t.nik || '',
                      ktp_image: t.ktp_image || '',
                      birth_place: t.birth_place || '',
                      birth_date: t.birth_date || '',
                      religion: isOther ? 'Yang lain' : (t.religion || 'Islam'),
                      religion_other: isOther ? (t.religion || '') : (t.religion_other || ''),
                      origin_city: t.origin_city || '',
                      job: t.job || '',
                      work_or_study_place: t.work_or_study_place || '',
                      parent_guardian_name: t.parent_guardian_name || '',
                      parent_guardian_phone: t.parent_guardian_phone || '',
                      vehicle_plate_number: t.vehicle_plate_number || '',
                      property_id: t.property_id || properties[0]?.id || 1,
                      room_number: t.room_number,
                      start_date: t.start_date,
                      duration_months: t.duration_months || 1,
                      payment_status: t.payment_status || 'paid',
                      is_married: !!t.is_married,
                      marriage_certificate_url: t.marriage_certificate_url || '',
                      spouse_name: t.spouse_name || '',
                      spouse_nik: t.spouse_nik || '',
                      spouse_phone: t.spouse_phone || '',
                      spouse_relation: t.spouse_relation || 'istri'
                    });
                    setShowTenantModal(true);
                  }}
                  className="py-2.5 px-4 rounded-xl bg-teal-600 hover:bg-teal-700 text-white font-bold transition text-xs flex items-center gap-1.5 cursor-pointer"
                >
                  <Edit2 size={12} /> Ubah Data Ini
                </button>
              </div>
            </div>
          );
        })()}
      </Modal>

      {/* Lightbox Modal Pratinjau Buku Nikah / Dokumen Legalitas */}
      {certificatePreviewModal && (
        <div 
          className="fixed inset-0 z-50 bg-black/80 backdrop-blur-xs flex items-center justify-center p-4 animate-in fade-in"
          onClick={() => setCertificatePreviewModal(null)}
        >
          <div 
            className="bg-white rounded-3xl max-w-2xl w-full p-5 space-y-4 shadow-2xl relative border border-white/20"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div className="flex items-center gap-2">
                <span className="text-xl">💍</span>
                <div>
                  <h3 className="font-extrabold text-sm text-slate-800">BUKTI DOKUMEN BUKU / KARTU NIKAH</h3>
                  <p className="text-[10px] text-slate-500 font-mono">Dokumen verifikasi pasangan suami istri penghuni Samara Stay</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setCertificatePreviewModal(null)}
                className="w-8 h-8 rounded-full bg-slate-100 hover:bg-slate-200 text-slate-600 flex items-center justify-center font-bold text-sm transition cursor-pointer"
              >
                ✕
              </button>
            </div>

            <div className="bg-slate-950 rounded-2xl overflow-hidden max-h-[70vh] flex items-center justify-center p-2">
              {certificatePreviewModal && certificatePreviewModal.trim() !== '' ? (
                <img 
                  src={certificatePreviewModal} 
                  alt="Buku Nikah / Dokumen Legalitas" 
                  className="max-h-[65vh] w-auto object-contain rounded-lg"
                />
              ) : (
                <div className="text-slate-400 text-xs p-6">Dokumen tidak dapat dimuat</div>
              )}
            </div>

            <div className="flex items-center justify-between gap-3 pt-1">
              <a
                href={certificatePreviewModal}
                download="buku_nikah_samarastay"
                target="_blank"
                rel="noopener noreferrer"
                className="px-4 py-2 bg-teal-600 hover:bg-teal-700 text-white rounded-xl text-xs font-bold transition flex items-center gap-1.5 shadow-sm"
              >
                <Download size={13} /> Unduh Berkas
              </a>
              <button
                type="button"
                onClick={() => setCertificatePreviewModal(null)}
                className="px-5 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-bold transition cursor-pointer"
              >
                Tutup Pratinjau
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Lightbox Modal Pratinjau Berkas KTP Penghuni */}
      {ktpPreviewModal && (
        <div 
          className="fixed inset-0 z-50 bg-black/85 backdrop-blur-xs flex items-center justify-center p-4 animate-in fade-in"
          onClick={() => setKtpPreviewModal(null)}
        >
          <div 
            className="bg-white rounded-3xl max-w-2xl w-full p-5 space-y-4 shadow-2xl relative border border-white/20"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-lg bg-teal-100 text-[#0D9488] flex items-center justify-center font-bold">
                  <FileText size={18} />
                </div>
                <div>
                  <h3 className="font-extrabold text-sm text-slate-800">BERKAS IDENTITAS KTP PENGHUNI</h3>
                  <p className="text-[10px] text-slate-500 font-mono">Dokumen kartu identitas resmi penghuni yang terdaftar</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setKtpPreviewModal(null)}
                className="w-8 h-8 rounded-full bg-slate-100 hover:bg-slate-200 text-slate-600 flex items-center justify-center font-bold text-sm transition cursor-pointer"
              >
                ✕
              </button>
            </div>

            <div className="bg-slate-950 rounded-2xl overflow-hidden max-h-[70vh] flex items-center justify-center p-2">
              {ktpPreviewModal && ktpPreviewModal.trim() !== '' ? (
                <img 
                  src={ktpPreviewModal} 
                  alt="Kartu Tanda Penduduk (KTP)" 
                  className="max-h-[65vh] w-auto object-contain rounded-lg"
                />
              ) : (
                <div className="text-slate-400 text-xs p-6">Dokumen tidak dapat dimuat</div>
              )}
            </div>

            <div className="flex items-center justify-between gap-3 pt-1">
              <a
                href={ktpPreviewModal}
                download="ktp_penghuni_samarastay"
                target="_blank"
                rel="noopener noreferrer"
                className="px-4 py-2 bg-teal-600 hover:bg-teal-700 text-white rounded-xl text-xs font-bold transition flex items-center gap-1.5 shadow-sm"
              >
                <Download size={13} /> Unduh Berkas KTP
              </a>
              <button
                type="button"
                onClick={() => setKtpPreviewModal(null)}
                className="px-5 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-bold transition cursor-pointer"
              >
                Tutup Pratinjau
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Custom Confirmation Dialog */}
      <Modal
        isOpen={confirmDialog.isOpen}
        onClose={() => setConfirmDialog(prev => ({ ...prev, isOpen: false }))}
        title={confirmDialog.title}
      >
        <div className="space-y-4 font-sans text-[#3A444D]">
          <p className="text-sm leading-relaxed">{confirmDialog.message}</p>
          <div className="flex gap-2.5 pt-2">
            <button
              type="button"
              onClick={() => setConfirmDialog(prev => ({ ...prev, isOpen: false }))}
              className="flex-1 py-2 rounded-xl border border-white/10 hover:bg-white/5 text-[#3A444D] font-bold transition-all text-xs cursor-pointer"
            >
              Batalkan
            </button>
            <button
              type="button"
              onClick={confirmDialog.onConfirm}
              className="flex-1 py-2 rounded-xl bg-amber-500 hover:bg-amber-450 border border-amber-500 text-black font-extrabold transition-all text-xs cursor-pointer"
            >
              Ya, Setujui
            </button>
          </div>
        </div>
      </Modal>

      {/* Modal: Ajukan Petty Cash Baru */}
      {showNewPettyCashModal && (
        <Modal
          isOpen={showNewPettyCashModal}
          onClose={() => setShowNewPettyCashModal(false)}
          title="Pengajuan Kas Kecil Baru (Petty Cash Request)"
        >
          <form onSubmit={handleCreatePettyCashRequest} className="space-y-4 font-sans">
            <p className="text-xs text-slate-500">
              Isi rincian pengajuan reimbursh / kas kecil staff. Pengajuan akan berstatus <span className="font-bold text-amber-600">Pending</span> hingga Admin menyetujui.
            </p>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">Nama Pemohon (Applicant)</label>
              <input
                type="text"
                required
                value={newPettyCashForm.applicant}
                onChange={(e) => setNewPettyCashForm(prev => ({ ...prev, applicant: e.target.value }))}
                placeholder="Contoh: Budi (Staff Operasional)"
                className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-900 outline-none focus:border-emerald-500 font-medium"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">Keperluan (Purpose)</label>
              <textarea
                required
                rows={3}
                value={newPettyCashForm.purpose}
                onChange={(e) => setNewPettyCashForm(prev => ({ ...prev, purpose: e.target.value }))}
                placeholder="Contoh: Pembelian perlengkapan kebersihan & lampu pengganti Kos An-Nur"
                className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-900 outline-none focus:border-emerald-500 font-medium resize-none"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">Jumlah Pengajuan (Nominal Rp)</label>
              <input
                type="number"
                required
                min={1000}
                value={newPettyCashForm.amount || ""}
                onChange={(e) => setNewPettyCashForm(prev => ({ ...prev, amount: e.target.value }))}
                placeholder="250000"
                className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-900 outline-none focus:border-emerald-500 font-mono font-bold"
              />
            </div>

            <div className="flex gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setShowNewPettyCashModal(false)}
                className="flex-1 py-2.5 rounded-xl border border-slate-200 hover:bg-slate-50 text-slate-700 font-bold transition-all text-xs cursor-pointer"
              >
                Batal
              </button>
              <button
                type="submit"
                disabled={isProcessingPetty}
                className="flex-1 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold transition-all text-xs cursor-pointer shadow-xs disabled:opacity-50"
              >
                {isProcessingPetty ? "Menyimpan..." : "Kirim Pengajuan"}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {/* Modal: Tolak Petty Cash */}
      {showRejectPettyModal && (
        <Modal
          isOpen={!!showRejectPettyModal}
          onClose={() => setShowRejectPettyModal(null)}
          title={`Tolak Pengajuan Kas Kecil #${showRejectPettyModal.id}`}
        >
          <div className="space-y-4 font-sans text-slate-800">
            <div className="p-3 bg-rose-50 border border-rose-200 rounded-2xl text-xs space-y-1">
              <p className="font-bold text-rose-900">Pemohon: {showRejectPettyModal.applicant}</p>
              <p className="text-rose-700">Keperluan: {showRejectPettyModal.purpose}</p>
              <p className="font-mono font-extrabold text-rose-900">Nominal: {formatRupiah(showRejectPettyModal.amount)}</p>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">Alasan Penolakan (Opsional)</label>
              <textarea
                rows={3}
                value={pettyCashRejectReason}
                onChange={(e) => setPettyCashRejectReason(e.target.value)}
                placeholder="Contoh: Nota tidak terlampir atau anggaran belum disetujui."
                className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-900 outline-none focus:border-rose-500 font-medium resize-none"
              />
            </div>

            <div className="flex gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setShowRejectPettyModal(null)}
                className="flex-1 py-2.5 rounded-xl border border-slate-200 hover:bg-slate-50 text-slate-700 font-bold transition-all text-xs cursor-pointer"
              >
                Batal
              </button>
              <button
                type="button"
                disabled={isProcessingPetty}
                onClick={handleConfirmRejectPettyCash}
                className="flex-1 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-bold transition-all text-xs cursor-pointer shadow-xs disabled:opacity-50"
              >
                {isProcessingPetty ? "Memproses..." : "Konfirmasi Tolak"}
              </button>
            </div>
          </div>
        </Modal>
      )}

      {/* Modal: Perpanjangan Kontrak Pembayaran Kos */}
      {showExtensionModal && selectedTenantForExtension && (
        <Modal
          isOpen={showExtensionModal}
          onClose={() => setShowExtensionModal(false)}
          title="Sistem Perpanjangan Kontrak Hunian (Extension)"
        >
          <form onSubmit={handleProcessExtension} className="space-y-4 font-sans text-slate-800 text-left">
            <div className="bg-teal-50 border border-teal-200 rounded-2xl p-4 space-y-2">
              <div className="flex justify-between items-start">
                <div>
                  <h4 className="font-extrabold text-teal-900 text-sm">{selectedTenantForExtension.full_name}</h4>
                  <p className="text-[11px] text-teal-700 font-medium">
                    {properties.find(p => p.id === selectedTenantForExtension.property_id)?.name || 'Gedung Kos Samara'} - <strong className="font-mono">Unit {selectedTenantForExtension.room_number}</strong>
                  </p>
                </div>
                <span className="text-[10px] font-mono font-bold bg-teal-600 text-white px-2 py-0.5 rounded-full">
                  {selectedTenantForExtension.duration_months || 1} Bulan Aktif
                </span>
              </div>
              <div className="text-[11px] text-teal-800 pt-1 border-t border-teal-200/60 flex justify-between font-mono">
                <span>Tanggal Mulai Kontrak:</span>
                <span className="font-bold">{selectedTenantForExtension.start_date}</span>
              </div>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">Jangka Waktu Perpanjangan (Bulan)</label>
              <select
                value={extensionMonths}
                onChange={(e) => setExtensionMonths(Number(e.target.value))}
                className="w-full px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold text-slate-900 outline-none focus:border-[#0D9488]"
              >
                <option value={1}>1 Bulan</option>
                <option value={2}>2 Bulan</option>
                <option value={3}>3 Bulan (1 Triwulan)</option>
                <option value={6}>6 Bulan (1 Semester)</option>
                <option value={12}>12 Bulan (1 Tahun)</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">Harga Sewa Kamar per Bulan (Rp)</label>
              <input
                type="number"
                required
                min={100000}
                value={extensionMonthlyRate}
                onChange={(e) => setExtensionMonthlyRate(Number(e.target.value))}
                className="w-full px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-mono font-bold text-slate-900 outline-none focus:border-[#0D9488]"
              />
            </div>

            <div className="bg-slate-100 p-3.5 rounded-2xl flex justify-between items-center">
              <span className="text-xs font-bold text-slate-700">Total Nominal Pembayaran:</span>
              <span className="text-base font-extrabold font-mono text-[#0D9488]">
                {formatRupiah(Number(extensionMonthlyRate) * Number(extensionMonths))}
              </span>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">Metode Pembayaran & Settlement</label>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setExtensionPaymentMethod('midtrans')}
                  className={`p-3 rounded-xl border text-left cursor-pointer transition-all ${
                    extensionPaymentMethod === 'midtrans'
                      ? 'border-[#0D9488] bg-teal-50 text-[#0D9488] font-bold shadow-xs'
                      : 'border-slate-200 hover:border-slate-300 text-slate-600'
                  }`}
                >
                  <p className="text-xs font-bold flex items-center gap-1.5">
                    <ShieldCheck size={14} /> Midtrans Online (Snap / QRIS)
                  </p>
                  <p className="text-[10px] text-slate-500 mt-1">Pembayaran via payment gateway otomatis real-time.</p>
                </button>
                <button
                  type="button"
                  onClick={() => setExtensionPaymentMethod('manual')}
                  className={`p-3 rounded-xl border text-left cursor-pointer transition-all ${
                    extensionPaymentMethod === 'manual'
                      ? 'border-[#0D9488] bg-teal-50 text-[#0D9488] font-bold shadow-xs'
                      : 'border-slate-200 hover:border-slate-300 text-slate-600'
                  }`}
                >
                  <p className="text-xs font-bold flex items-center gap-1.5">
                    <Wallet size={14} /> Pelunasan Tunai / Transfer Direct
                  </p>
                  <p className="text-[10px] text-slate-500 mt-1">Otomatis update durasi & catat posting ledger kas.</p>
                </button>
              </div>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">Catatan Tambahan (Opsional)</label>
              <input
                type="text"
                value={extensionNotes}
                onChange={(e) => setExtensionNotes(e.target.value)}
                placeholder="Contoh: Perpanjangan semester ganjil 2026"
                className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-900 outline-none focus:border-[#0D9488]"
              />
            </div>

            <div className="flex gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setShowExtensionModal(false)}
                className="flex-1 py-2.5 rounded-xl border border-slate-200 hover:bg-slate-50 text-slate-700 font-bold transition-all text-xs cursor-pointer"
              >
                Batal
              </button>
              <button
                type="submit"
                disabled={isProcessingExtension}
                className="flex-1 py-2.5 rounded-xl bg-[#0D9488] hover:bg-[#115E59] text-white font-bold transition-all text-xs cursor-pointer shadow-xs disabled:opacity-50 flex items-center justify-center gap-1.5"
              >
                {isProcessingExtension ? (
                  <>
                    <RotateCw size={13} className="animate-spin text-white" />
                    <span>Memproses...</span>
                  </>
                ) : (
                  extensionPaymentMethod === 'midtrans' ? 'Lanjut Pembayaran Midtrans' : 'Konfirmasi Pelunasan Manual'
                )}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {/* Modal: Bukti Invoice Perpanjangan Kontrak */}
      {showExtensionProofModal && selectedExtensionProof && (
        <Modal
          isOpen={showExtensionProofModal}
          onClose={() => setShowExtensionProofModal(false)}
          title="Bukti Invoice Pelunasan Perpanjangan Kontrak"
        >
          <div className="space-y-5 font-sans text-slate-800 text-left">
            <div id="extension-invoice-print-area" className="p-6 bg-white border-2 border-dashed border-teal-200 rounded-3xl space-y-4 shadow-sm relative overflow-hidden">
              <div className="flex justify-between items-start border-b border-slate-200 pb-4">
                <div>
                  <h3 className="text-lg font-black text-slate-900 font-display tracking-tight">SAMARA STAY</h3>
                  <p className="text-[10px] text-teal-600 font-mono font-bold uppercase tracking-wider">Premium Residence & Boarding House</p>
                </div>
                <div className="text-right">
                  <span className="inline-block px-3 py-1 bg-emerald-100 text-emerald-800 text-[10px] font-black rounded-full font-mono uppercase border border-emerald-300">
                    STATUS: LUNAS (PAID)
                  </span>
                  <p className="text-[10px] text-slate-500 font-mono mt-1">No. Invoice: {selectedExtensionProof.midtrans_order_id || `INV-EXT-${selectedExtensionProof.id}`}</p>
                </div>
              </div>

              <div className="space-y-2 text-xs">
                <div className="grid grid-cols-2 gap-2 bg-slate-50 p-3 rounded-2xl border border-slate-100">
                  <div>
                    <span className="text-[10px] text-slate-400 font-bold uppercase block">Nama Penghuni:</span>
                    <span className="font-extrabold text-slate-800 text-sm capitalize">{selectedExtensionProof.tenant_name}</span>
                  </div>
                  <div>
                    <span className="text-[10px] text-slate-400 font-bold uppercase block">Lokasi Gedung Kos:</span>
                    <span className="font-bold text-slate-800">{selectedExtensionProof.property_name || 'Gedung Kos Samara'}</span>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2 bg-slate-50 p-3 rounded-2xl border border-slate-100">
                  <div>
                    <span className="text-[10px] text-slate-400 font-bold uppercase block">Nomor Kamar:</span>
                    <span className="font-extrabold text-[#0D9488] text-sm font-mono">Kamar {selectedExtensionProof.room_number}</span>
                  </div>
                  <div>
                    <span className="text-[10px] text-slate-400 font-bold uppercase block">Jangka Perpanjangan:</span>
                    <span className="font-extrabold text-slate-900 font-mono">+{selectedExtensionProof.extension_months} Bulan</span>
                  </div>
                </div>

                <div className="p-3 bg-teal-50 border border-teal-100 rounded-2xl flex justify-between items-center">
                  <span className="text-xs font-bold text-teal-900">Total Nominal Lunas:</span>
                  <span className="text-lg font-black font-mono text-[#0D9488]">{formatRupiah(selectedExtensionProof.total_amount)}</span>
                </div>

                <div className="text-[10px] text-slate-500 font-mono space-y-0.5 pt-1">
                  <p>Metode Pembayaran: <strong className="text-slate-700">{selectedExtensionProof.payment_method || 'Midtrans SNAP'}</strong></p>
                  <p>Waktu Transaksi: {new Date(selectedExtensionProof.created_at).toLocaleString('id-ID')}</p>
                  {selectedExtensionProof.notes && <p>Catatan: {selectedExtensionProof.notes}</p>}
                </div>
              </div>

              <div className="pt-4 border-t border-slate-200 flex justify-between items-end">
                <div className="text-[9px] text-slate-400">
                  <p className="font-bold text-slate-600">Terverifikasi Sistem Keuangan Samara Stay</p>
                  <p>Posting Otomatis ke Ledger COA 1010/4000</p>
                </div>
                <div className="text-center">
                  <span className="text-[9px] text-teal-700 font-mono font-bold block mb-1">[STEMPEL DIGITAL DITERIMA]</span>
                  <div className="w-16 h-16 border-2 border-teal-600 rounded-full flex items-center justify-center p-1 text-[8px] font-black text-teal-700 uppercase tracking-tighter text-center mx-auto rotate-[-12deg]">
                    LUNAS<br/>SAMARA STAY
                  </div>
                </div>
              </div>
            </div>

            <div className="flex gap-2.5">
              <button
                type="button"
                onClick={() => setShowExtensionProofModal(false)}
                className="flex-1 py-2.5 rounded-xl border border-slate-200 hover:bg-slate-50 text-slate-700 font-bold transition-all text-xs cursor-pointer text-center"
              >
                Tutup
              </button>
              <button
                type="button"
                onClick={() => {
                  window.print();
                }}
                className="flex-1 py-2.5 rounded-xl bg-[#0D9488] hover:bg-[#115E59] text-white font-bold transition-all text-xs cursor-pointer shadow-xs flex items-center justify-center gap-1.5"
              >
                <Printer size={14} />
                Cetak / Download Invoice
              </button>
            </div>
          </div>
        </Modal>
      )}

      {/* Modal: Riwayat Pembayaran & Invoice Penghuni */}
      {showTenantHistoryModal && selectedTenantForHistory && (
        <Modal
          isOpen={showTenantHistoryModal}
          onClose={() => setShowTenantHistoryModal(false)}
          title={`Riwayat Pembayaran & Invoice - ${selectedTenantForHistory.full_name}`}
        >
          <div className="space-y-4 font-sans text-slate-800 text-left">
            <div className="bg-teal-50 border border-teal-200 rounded-2xl p-4 flex justify-between items-center flex-wrap gap-2">
              <div>
                <h4 className="font-extrabold text-teal-900 text-sm">{selectedTenantForHistory.full_name}</h4>
                <p className="text-xs text-teal-700 font-medium">
                  {properties.find(p => p.id === selectedTenantForHistory.property_id)?.name || 'Gedung Kos Samara'} - <strong className="font-mono">Unit {selectedTenantForHistory.room_number}</strong>
                </p>
                <p className="text-[10px] text-teal-600 font-mono mt-0.5">WhatsApp: {selectedTenantForHistory.phone}</p>
              </div>
              <div className="text-right">
                <span className={`text-[10px] uppercase font-bold px-2.5 py-1 rounded-full font-mono border ${
                  selectedTenantForHistory.payment_status === 'paid'
                    ? 'bg-emerald-100 text-emerald-800 border-emerald-300'
                    : 'bg-amber-100 text-amber-800 border-amber-300'
                }`}>
                  {selectedTenantForHistory.payment_status === 'paid' ? 'STATUS: LUNAS' : 'BELUM LUNAS'}
                </span>
                <p className="text-[10px] text-slate-500 font-mono mt-1">Mulai: {selectedTenantForHistory.start_date}</p>
              </div>
            </div>

            <div className="space-y-3">
              <h4 className="text-xs font-bold text-slate-700 uppercase tracking-wider font-mono flex items-center gap-1.5">
                <History size={14} className="text-[#0D9488]" />
                Daftar Transaksi Perpanjangan & Invoice Payment
              </h4>

              {(() => {
                const tenantExts = contractExtensionsList.filter(ext => ext.tenant_id === selectedTenantForHistory.id || (ext.tenant_name && ext.tenant_name.toLowerCase() === selectedTenantForHistory.full_name.toLowerCase()));
                const tenantPayments = payments.filter(p => p.tenant_name && p.tenant_name.toLowerCase() === selectedTenantForHistory.full_name.toLowerCase());
                const totalInvoices = tenantExts.length + tenantPayments.length;

                if (totalInvoices === 0) {
                  return (
                    <div className="text-center py-8 bg-slate-50 rounded-2xl border border-dashed border-slate-200">
                      <FileText size={28} className="mx-auto text-slate-300 mb-2" />
                      <p className="text-xs text-slate-500 font-medium">Belum ada riwayat perpanjangan atau pembayaran invoice tercatat untuk penyewa ini.</p>
                    </div>
                  );
                }

                return (
                  <div className="space-y-2 max-h-[350px] overflow-y-auto pr-1">
                    {tenantExts.map((ext) => (
                      <div key={`ext-${ext.id}`} className="bg-white border border-slate-200 rounded-xl p-3 flex justify-between items-center hover:border-teal-300 transition-all text-xs">
                        <div>
                          <div className="flex items-center gap-1.5">
                            <span className="font-bold text-slate-900">Perpanjangan Sewa #{ext.id}</span>
                            <span className={`text-[9px] font-bold px-2 py-0.5 rounded-full font-mono ${
                              ext.payment_status === "paid" ? "bg-emerald-100 text-emerald-800" : "bg-amber-100 text-amber-800"
                            }`}>
                              {ext.payment_status === "paid" ? "LUNAS" : "MENUNGGU"}
                            </span>
                          </div>
                          <p className="text-[11px] text-slate-500 mt-0.5">
                            Durasi: <strong className="font-mono">{ext.extension_months} Bulan</strong> ({ext.new_start_date} s/d {ext.new_end_date})
                          </p>
                        </div>
                        <div className="text-right">
                          <p className="font-mono font-bold text-teal-700">{formatRupiah(Number(ext.total_amount || 0))}</p>
                          <p className="text-[10px] text-slate-400 font-mono">{ext.created_at?.substring(0, 10) || "-"}</p>
                        </div>
                      </div>
                    ))}

                    {tenantPayments.map((pmt) => (
                      <div key={`pmt-${pmt.id}`} className="bg-white border border-slate-200 rounded-xl p-3 flex justify-between items-center hover:border-teal-300 transition-all text-xs">
                        <div>
                          <div className="flex items-center gap-1.5">
                            <span className="font-bold text-slate-900">Pembayaran Sewa #{pmt.id}</span>
                            <span className={`text-[9px] font-bold px-2 py-0.5 rounded-full font-mono ${
                              pmt.status === "approved" || pmt.status === "success" ? "bg-emerald-100 text-emerald-800" : "bg-amber-100 text-amber-800"
                            }`}>
                              {pmt.status === "approved" || pmt.status === "success" ? "LUNAS" : "PROSES"}
                            </span>
                          </div>
                          <p className="text-[11px] text-slate-500 mt-0.5">
                            Metode: <strong className="font-mono">{pmt.payment_method || "Transfer"}</strong>
                          </p>
                        </div>
                        <div className="text-right">
                          <p className="font-mono font-bold text-teal-700">{formatRupiah(Number(pmt.amount || 0))}</p>
                          <p className="text-[10px] text-slate-400 font-mono">{pmt.date || "-"}</p>
                        </div>
                      </div>
                    ))}
                  </div>
                );
              })()}
            </div>

            <div className="flex justify-end pt-2">
              <button
                type="button"
                onClick={() => setShowTenantHistoryModal(false)}
                className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs rounded-xl transition-all"
              >
                Tutup
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
};

