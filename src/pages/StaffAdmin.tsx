import React, { useState, useMemo } from 'react';
import { 
  Building2, Bed, CheckCircle2, Clock, AlertTriangle, Wrench, 
  Key, Phone, UserCheck, Plus, Search, Filter, Calendar, 
  FileText, RefreshCw, MessageSquare, Send, Check, X, 
  ExternalLink, Sparkles, UserX, AlertCircle, ArrowUpRight,
  ChevronRight, ArrowRightLeft, Brush, DoorOpen, Shield,
  Wallet, ShieldCheck, Megaphone, Radio, Box, DollarSign, Edit, Trash2
} from 'lucide-react';
import { useRealtimeTable } from '../hooks/useRealtimeTable';
import { database } from '../lib/supabase';
import { todayJakarta } from '../lib/dateUtils';
import { Room, RoomStatus, Tenant, Survey, Maintenance, Property, ContractExtension, PettyCashRequest, ActivityLog, FixedAsset } from '../types';
import { useAuth } from '../hooks/useAuth';
import { formatRupiah } from '../utils/formatCurrency';
import { AssetManagementSection } from '../components/AssetManagementSection';
import { LIST_COLUMNS_TENANTS, LIST_COLUMNS_CONTRACT_EXTENSIONS } from '../lib/queryBudget';
import { confirmAction } from '../context/NotificationContext';

export default function StaffAdmin() {
  const { user } = useAuth();

  // 1. Live Realtime Data Subscriptions (G10: projected columns for list views)
  const { data: properties = [] } = useRealtimeTable<Property>('properties', () => database.fetchProperties());
  const { data: rooms = [], refetch: refetchRooms } = useRealtimeTable<Room>('rooms', () => database.fetchRooms());
  const { data: tenants = [], refetch: refetchTenants } = useRealtimeTable<Tenant>('tenants', () => database.fetchTenants({ columns: LIST_COLUMNS_TENANTS }));
  const { data: surveys = [], refetch: refetchSurveys } = useRealtimeTable<Survey>('surveys', () => database.fetchSurveys());
  const { data: maintenanceList = [], refetch: refetchMaintenance } = useRealtimeTable<Maintenance>('maintenance', () => database.fetchMaintenance());
  const { data: extensions = [], refetch: refetchExtensions } = useRealtimeTable<ContractExtension>('contract_extensions', () => database.fetchContractExtensions({ columns: LIST_COLUMNS_CONTRACT_EXTENSIONS }));
  const { data: pettyCashList = [], refetch: refetchPettyCash } = useRealtimeTable<PettyCashRequest>('petty_cash_requests', () => database.fetchPettyCashRequests());
  const { data: activityLogs = [], refetch: refetchActivityLogs } = useRealtimeTable<ActivityLog>('activity_logs', () => database.fetchActivityLogs({ limit: 100 }));
  const { data: fixedAssets = [], refetch: refetchFixedAssets } = useRealtimeTable<FixedAsset>('fixed_assets', () => database.fetchFixedAssets());

  // 2. Local Navigation & Filtering States
  const [activeTab, setActiveTab] = useState<'rooms' | 'surveys' | 'tenants' | 'maintenance' | 'assets' | 'petty_cash' | 'shift_log'>('rooms');
  const [selectedPropertyId, setSelectedPropertyId] = useState<string>('all');
  const [roomFilterStatus, setRoomFilterStatus] = useState<string>('all');
  const [roomFilterKosanCategory, setRoomFilterKosanCategory] = useState<string>('all');
  const [roomFilterType, setRoomFilterType] = useState<'all' | 'Standard' | 'Deluxe' | 'Premium' | 'Premium Plus'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [toastMessage, setToastMessage] = useState<{ text: string; type: 'success' | 'error' | 'info' } | null>(null);

  const getPropertyCategoryLabel = (name: string): string => {
    const lower = (name || '').toLowerCase();
    if (lower.includes('tiara')) return 'Compact Kos';
    if (lower.includes('atika')) return 'Urban hub kos';
    if (lower.includes('samara')) return 'Companion kos';
    return name;
  };

  // 3. Operational Modals State
  // Modal: Change Room Status
  const [selectedRoomForStatus, setSelectedRoomForStatus] = useState<Room | null>(null);
  const [newRoomStatus, setNewRoomStatus] = useState<RoomStatus>('available');
  const [newRoomType, setNewRoomType] = useState<Room['room_type']>('Standard');

  // Modal: Maintenance Ticket (Create & Edit)
  const [showMaintenanceModal, setShowMaintenanceModal] = useState(false);
  const [editingMaintenanceId, setEditingMaintenanceId] = useState<number | null>(null);
  const [maintenanceForm, setMaintenanceForm] = useState({
    property_id: properties[0]?.id || 1,
    room: '',
    title: '',
    priority: 'Normal' as 'Normal' | 'High' | 'Critical',
    desc_field: '',
    tech: 'Teknisi In-House',
    reported_by: '',
    cost: '' as string | number,
    post_to_finance: true,
    credit_account_id: 1010
  });

  // Modal: Survey (Create & Edit)
  const [showSurveyModal, setShowSurveyModal] = useState(false);
  const [editingSurveyId, setEditingSurveyId] = useState<string | number | null>(null);
  const [surveyForm, setSurveyForm] = useState({
    property_id: properties[0]?.id || 1,
    tenant_name: '',
    phone: '',
    email: '',
    room_number: '',
    survey_date: todayJakarta(),
    survey_time_slot: '10:00 - 12:00 WIB',
    dp_amount: '0',
    payment_method: 'Tanpa DP',
    status: 'survey_confirmed' as Survey['status']
  });

  // Modal: Tenant (Create & Edit)
  const [showTenantModal, setShowTenantModal] = useState(false);
  const [editingTenantId, setEditingTenantId] = useState<number | null>(null);
  const [tenantForm, setTenantForm] = useState({
    property_id: properties[0]?.id || 1,
    full_name: '',
    phone: '',
    email: '',
    nik: '',
    job: 'Karyawan Swasta',
    room_number: '',
    start_date: todayJakarta(),
    duration_months: 1,
    status: 'active' as Tenant['status'],
    payment_status: 'paid' as Tenant['payment_status']
  });

  // Modal: Input / Update Biaya Perbaikan & Sinkron Laporan Keuangan
  const [costModalTicket, setCostModalTicket] = useState<Maintenance | null>(null);
  const [ticketCostInput, setTicketCostInput] = useState<string>('');
  const [ticketCostPostToFinance, setTicketCostPostToFinance] = useState<boolean>(true);
  const [ticketCostCreditAccount, setTicketCostCreditAccount] = useState<number>(1010);
  const [isSubmittingCost, setIsSubmittingCost] = useState<boolean>(false);

  // Modal: Contract Extension
  const [showExtensionModal, setShowExtensionModal] = useState(false);
  const [selectedTenantForExtension, setSelectedTenantForExtension] = useState<Tenant | null>(null);
  const [extensionMonths, setExtensionMonths] = useState(1);
  const [extensionMonthlyRate, setExtensionMonthlyRate] = useState(1500000);
  const [extensionPaymentMethod, setExtensionPaymentMethod] = useState<'Tunai' | 'Transfer Bank' | 'Midtrans SNAP'>('Tunai');
  const [extensionNotes, setExtensionNotes] = useState('');
  const [isSubmittingExtension, setIsSubmittingExtension] = useState(false);

  // Modal: Check-In Form
  const [showCheckInModal, setShowCheckInModal] = useState(false);
  const [selectedRoomForCheckIn, setSelectedRoomForCheckIn] = useState<Room | null>(null);
  const [checkInForm, setCheckInForm] = useState({
    full_name: '',
    phone: '',
    email: '',
    nik: '',
    duration_months: 1,
    key_received: true,
    smartcard_given: true,
    room_inspection_done: true,
    notes: 'Kunci fisik & smart card diserahkan saat check-in.'
  });
  const [isCheckingIn, setIsCheckingIn] = useState(false);
  const [surveyActionId, setSurveyActionId] = useState<string | number | null>(null);

  // Modal: Check-Out Form
  const [showCheckOutModal, setShowCheckOutModal] = useState(false);
  const [selectedTenantForCheckOut, setSelectedTenantForCheckOut] = useState<Tenant | null>(null);
  const [checkOutForm, setCheckOutForm] = useState({
    key_returned: true,
    smartcard_returned: true,
    room_condition: 'bersih', // 'bersih' | 'rusak_ringan' | 'perlu_perbaikan'
    notes: 'Penghuni telah mengembalikan kunci unit.'
  });

  // Modal: Petty Cash Request (Create & Edit)
  const [showPettyCashModal, setShowPettyCashModal] = useState(false);
  const [editingPettyCashId, setEditingPettyCashId] = useState<number | null>(null);
  const [pettyCashForm, setPettyCashForm] = useState({
    amount: '',
    purpose: '',
    date: todayJakarta()
  });
  const [isSubmittingPetty, setIsSubmittingPetty] = useState(false);

  // Modal: Urgent Memo to Super Admin & Owner
  const [showUrgentMemoModal, setShowUrgentMemoModal] = useState(false);
  const [urgentMemoForm, setUrgentMemoForm] = useState({
    title: '',
    detail: '',
    severity: 'high' as 'high' | 'critical'
  });
  const [isSendingMemo, setIsSendingMemo] = useState(false);

  // Shift Log (Handover Notes) Stored in Local State with Timestamp
  const [shiftLogs, setShiftLogs] = useState<{ id: string; author: string; time: string; text: string; urgent: boolean }[]>(() => {
    try {
      const saved = localStorage.getItem('samara_staff_shift_logs');
      if (!saved) return [];
      const parsed = JSON.parse(saved);
      return Array.isArray(parsed) ? parsed.filter(l => !['log-1', 'log-2'].includes(l.id)) : [];
    } catch {
      return [];
    }
  });
  const [newLogText, setNewLogText] = useState('');
  const [newLogUrgent, setNewLogUrgent] = useState(false);

  const showToast = (text: string, type: 'success' | 'error' | 'info' = 'success') => {
    setToastMessage({ text, type });
    setTimeout(() => setToastMessage(null), 3500);
  };

  const handleRefreshAll = async () => {
    setIsRefreshing(true);
    try {
      await Promise.all([
        refetchRooms(),
        refetchTenants(),
        refetchSurveys(),
        refetchMaintenance(),
        refetchExtensions(),
        refetchPettyCash(),
        refetchActivityLogs(),
        refetchFixedAssets()
      ]);
      showToast('Data operasional staf, kas kecil, aset, & log berhasil disinkronkan dari Supabase.');
    } catch (e) {
      showToast('Gagal memuat ulang data.', 'error');
    } finally {
      setIsRefreshing(false);
    }
  };

  // Filtered Properties & Rooms
  const filteredRooms = useMemo(() => {
    return rooms.filter(room => {
      const matchProp = selectedPropertyId === 'all' || String(room.property_id) === String(selectedPropertyId);
      const parentProp = properties.find(p => p.id === room.property_id);
      const matchKosanCategory = roomFilterKosanCategory === 'all' ||
        getPropertyCategoryLabel(parentProp?.name || '').toLowerCase() === roomFilterKosanCategory.toLowerCase();
      const matchStatus = roomFilterStatus === 'all' || room.status === roomFilterStatus;
      const matchType = roomFilterType === 'all' || (room.room_type || 'Standard') === roomFilterType;
      const matchSearch = !searchQuery || 
        room.room_number.toLowerCase().includes(searchQuery.toLowerCase()) ||
        (room.room_type && room.room_type.toLowerCase().includes(searchQuery.toLowerCase())) ||
        (room.current_tenant_name && room.current_tenant_name.toLowerCase().includes(searchQuery.toLowerCase())) ||
        getPropertyCategoryLabel(parentProp?.name || '').toLowerCase().includes(searchQuery.toLowerCase());
      return matchProp && matchKosanCategory && matchStatus && matchType && matchSearch;
    });
  }, [rooms, properties, selectedPropertyId, roomFilterKosanCategory, roomFilterStatus, roomFilterType, searchQuery]);

  // Operational Room Counts
  const roomMetrics = useMemo(() => {
    const scopeRooms = selectedPropertyId === 'all' 
      ? rooms 
      : rooms.filter(r => String(r.property_id) === String(selectedPropertyId));

    const total = scopeRooms.length;
    const occupied = scopeRooms.filter(r => r.status === 'occupied').length;
    const available = scopeRooms.filter(r => r.status === 'available').length;
    const maintenance = scopeRooms.filter(r => r.status === 'maintenance').length;
    const cleaning = scopeRooms.filter(r => r.status === 'cleaning' || r.status === 'reserved').length;
    const occupancyRate = total > 0 ? Math.round((occupied / total) * 100) : 0;

    return { total, occupied, available, maintenance, cleaning, occupancyRate };
  }, [rooms, selectedPropertyId]);

  // Filtered Surveys
  const filteredSurveys = useMemo(() => {
    return surveys.filter(s => {
      const matchProp = selectedPropertyId === 'all' || String(s.property_id) === String(selectedPropertyId);
      const matchSearch = !searchQuery || 
        s.tenant_name.toLowerCase().includes(searchQuery.toLowerCase()) ||
        s.phone.includes(searchQuery) ||
        (s.room_number && s.room_number.toLowerCase().includes(searchQuery.toLowerCase()));
      return matchProp && matchSearch;
    });
  }, [surveys, selectedPropertyId, searchQuery]);

  // Filtered Tenants
  const filteredTenants = useMemo(() => {
    return tenants.filter(t => {
      const matchProp = selectedPropertyId === 'all' || String(t.property_id) === String(selectedPropertyId);
      const matchSearch = !searchQuery || 
        t.full_name.toLowerCase().includes(searchQuery.toLowerCase()) ||
        t.phone.includes(searchQuery) ||
        t.room_number.toLowerCase().includes(searchQuery.toLowerCase());
      return matchProp && matchSearch;
    });
  }, [tenants, selectedPropertyId, searchQuery]);

  // Filtered Maintenance Tickets
  const filteredMaintenance = useMemo(() => {
    return maintenanceList.filter(m => {
      const matchProp = selectedPropertyId === 'all' || String(m.property_id) === String(selectedPropertyId);
      const matchSearch = !searchQuery || 
        m.title.toLowerCase().includes(searchQuery.toLowerCase()) ||
        m.room.toLowerCase().includes(searchQuery.toLowerCase());
      return matchProp && matchSearch;
    });
  }, [maintenanceList, selectedPropertyId, searchQuery]);

  // Open WhatsApp Helper
  const handleOpenWhatsApp = (rawPhone: string, defaultMsg: string = '') => {
    let clean = (rawPhone || '').replace(/\D/g, '');
    if (clean.startsWith('0')) {
      clean = '62' + clean.slice(1);
    } else if (!clean.startsWith('62') && clean.length > 5) {
      clean = '62' + clean;
    }
    const url = `https://wa.me/${clean}?text=${encodeURIComponent(defaultMsg)}`;
    window.open(url, '_blank');
  };

  // Quick Room Status & Category Update
  const handleUpdateRoomStatus = async () => {
    if (!selectedRoomForStatus) return;
    try {
      const updated: Room = { ...selectedRoomForStatus, status: newRoomStatus, room_type: newRoomType };
      await database.saveRoom(updated);
      await database.logActivity(
        user?.name || 'Staff Lapangan',
        'UPDATE_ROOM_STATUS',
        `Kamar ${selectedRoomForStatus.room_number}: Status "${newRoomStatus}", Kategori "${newRoomType}"`
      );
      showToast(`Kamar ${selectedRoomForStatus.room_number} diperbarui: Status "${newRoomStatus}" (${newRoomType}).`);
      setSelectedRoomForStatus(null);
      await Promise.all([refetchRooms(), refetchActivityLogs()]);
    } catch (err: any) {
      showToast(err.message || 'Gagal mengubah status kamar.', 'error');
    }
  };

  // Submit New or Edited Maintenance Ticket
  const handleCreateMaintenanceTicket = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!maintenanceForm.room || !maintenanceForm.title) {
      showToast('Nomor kamar dan keluhan wajib diisi.', 'error');
      return;
    }

    try {
      const parsedCost = Number(maintenanceForm.cost) || 0;
      const willPostToFinance = Boolean(maintenanceForm.post_to_finance && parsedCost > 0);
      const existingTicket = editingMaintenanceId ? maintenanceList.find(m => m.id === editingMaintenanceId) : null;

      const ticketPayload: Partial<Maintenance> & {
        post_to_finance?: boolean;
        debit_account_id?: number;
        credit_account_id?: number;
      } = {
        ...(existingTicket ? { id: existingTicket.id, status: existingTicket.status, date: existingTicket.date } : { status: 'open', date: todayJakarta() }),
        property_id: Number(maintenanceForm.property_id),
        room: maintenanceForm.room.trim(),
        title: maintenanceForm.title.trim(),
        priority: maintenanceForm.priority,
        desc_field: maintenanceForm.desc_field.trim() || 'Laporan operasional staf kos',
        tech: maintenanceForm.tech.trim() || 'Teknisi In-House',
        reported_by: maintenanceForm.reported_by.trim() || user?.name || 'Staff Lapangan',
        cost: parsedCost,
        post_to_finance: willPostToFinance,
        debit_account_id: 5100,
        credit_account_id: maintenanceForm.credit_account_id || 1010
      };

      await database.saveMaintenance(ticketPayload);
      await database.logActivity(
        user?.name || 'Staff Lapangan',
        editingMaintenanceId ? 'UPDATE_MAINTENANCE' : 'CREATE_MAINTENANCE',
        `Tiket Perbaikan Kamar ${maintenanceForm.room}: ${maintenanceForm.title} (Pelapor: ${ticketPayload.reported_by}, Teknisi: ${ticketPayload.tech}${parsedCost > 0 ? `, Biaya: Rp ${parsedCost.toLocaleString('id-ID')}` : ''}${willPostToFinance ? ' [Masuk Laporan Keuangan]' : ''})`
      );
      showToast(editingMaintenanceId
        ? `Tiket perbaikan Kamar ${maintenanceForm.room} berhasil diperbarui.`
        : `Tiket perbaikan untuk Kamar ${maintenanceForm.room} berhasil dicatat${willPostToFinance ? ' dan biaya otomatis masuk laporan keuangan!' : '.'}`
      );
      setShowMaintenanceModal(false);
      setEditingMaintenanceId(null);
      setMaintenanceForm({
        property_id: properties[0]?.id || 1,
        room: '',
        title: '',
        priority: 'Normal',
        desc_field: '',
        tech: 'Teknisi In-House',
        reported_by: '',
        cost: '',
        post_to_finance: true,
        credit_account_id: 1010
      });
      await Promise.all([refetchMaintenance(), refetchActivityLogs()]);
    } catch (err: any) {
      showToast(err.message || 'Gagal menyimpan tiket perbaikan.', 'error');
    }
  };

  const handleDeleteMaintenanceTicket = async (ticket: Maintenance) => {
    if (!(await confirmAction(`Hapus tiket perbaikan "${ticket.title}" (Kamar ${ticket.room})?`))) return;
    try {
      await database.deleteMaintenance(ticket.id);
      await database.logActivity(
        user?.name || 'Staff Lapangan',
        'DELETE_MAINTENANCE',
        `Menghapus tiket perbaikan Kamar ${ticket.room}: ${ticket.title}`
      );
      showToast('Tiket perbaikan berhasil dihapus.');
      await Promise.all([refetchMaintenance(), refetchActivityLogs()]);
    } catch (err: any) {
      showToast(err.message || 'Gagal menghapus tiket perbaikan.', 'error');
    }
  };

  // Save Survey (Create / Update)
  const handleSaveSurvey = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!surveyForm.tenant_name.trim() || !surveyForm.phone.trim()) {
      showToast('Nama calon penyewa dan nomor WhatsApp wajib diisi.', 'error');
      return;
    }
    try {
      const existing = editingSurveyId ? surveys.find(s => String(s.id) === String(editingSurveyId)) : null;
      await database.saveSurvey({
        ...(existing || {}),
        ...(editingSurveyId ? { id: editingSurveyId as any } : { invoice_id: `SRV-${Date.now()}` }),
        property_id: Number(surveyForm.property_id) || properties[0]?.id || 1,
        tenant_name: surveyForm.tenant_name.trim(),
        phone: surveyForm.phone.trim(),
        email: surveyForm.email.trim() || `${surveyForm.phone.trim()}@samarastay.co.id`,
        room_number: surveyForm.room_number.trim() || '101',
        survey_date: surveyForm.survey_date || todayJakarta(),
        survey_time_slot: surveyForm.survey_time_slot || '10:00 - 12:00 WIB',
        dp_amount: Number(surveyForm.dp_amount) || 0,
        payment_method: surveyForm.payment_method || 'Tanpa DP',
        status: surveyForm.status
      });
      await database.logActivity(
        user?.name || 'Staff Lapangan',
        editingSurveyId ? 'UPDATE_SURVEY' : 'CREATE_SURVEY',
        `${editingSurveyId ? 'Memperbarui' : 'Menjadwalkan'} survey: ${surveyForm.tenant_name} (Kamar ${surveyForm.room_number || 'Sembarang'})`
      );
      showToast(editingSurveyId ? 'Jadwal survey berhasil diperbarui.' : 'Jadwal survey baru berhasil ditambahkan.');
      setShowSurveyModal(false);
      setEditingSurveyId(null);
      await Promise.all([refetchSurveys(), refetchActivityLogs()]);
    } catch (err: any) {
      showToast(err.message || 'Gagal menyimpan jadwal survey.', 'error');
    }
  };

  const handleDeleteSurvey = async (survey: Survey) => {
    if (!(await confirmAction(`Hapus jadwal survey atas nama "${survey.tenant_name}"?`))) return;
    try {
      await database.deleteSurvey(survey.id);
      await database.logActivity(
        user?.name || 'Staff Lapangan',
        'DELETE_SURVEY',
        `Menghapus jadwal survey: ${survey.tenant_name}`
      );
      showToast('Jadwal survey berhasil dihapus.');
      await Promise.all([refetchSurveys(), refetchActivityLogs()]);
    } catch (err: any) {
      showToast(err.message || 'Gagal menghapus jadwal survey.', 'error');
    }
  };

  // Save Tenant (Create / Update)
  const handleSaveTenant = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!tenantForm.full_name.trim() || !tenantForm.phone.trim() || !tenantForm.room_number.trim()) {
      showToast('Nama penghuni, No. HP, dan nomor kamar wajib diisi.', 'error');
      return;
    }
    try {
      const existing = editingTenantId ? tenants.find(t => t.id === editingTenantId) : null;
      await database.saveTenant({
        ...(existing || {}),
        ...(editingTenantId ? { id: editingTenantId } : {}),
        property_id: Number(tenantForm.property_id) || properties[0]?.id || 1,
        full_name: tenantForm.full_name.trim(),
        phone: tenantForm.phone.trim(),
        email: tenantForm.email.trim() || `${tenantForm.phone.trim()}@samarastay.co.id`,
        nik: tenantForm.nik.trim() || undefined,
        job: tenantForm.job.trim() || 'Penghuni Kos',
        room_number: tenantForm.room_number.trim(),
        start_date: tenantForm.start_date || todayJakarta(),
        duration_months: Number(tenantForm.duration_months) || 1,
        status: tenantForm.status,
        payment_status: tenantForm.payment_status
      });
      await database.logActivity(
        user?.name || 'Staff Lapangan',
        editingTenantId ? 'UPDATE_TENANT' : 'CREATE_TENANT',
        `${editingTenantId ? 'Memperbarui' : 'Menambahkan'} data penghuni: ${tenantForm.full_name} (Kamar ${tenantForm.room_number})`
      );
      showToast(editingTenantId ? 'Data penghuni berhasil diperbarui.' : 'Penghuni baru berhasil ditambahkan.');
      setShowTenantModal(false);
      setEditingTenantId(null);
      await Promise.all([refetchTenants(), refetchRooms(), refetchActivityLogs()]);
    } catch (err: any) {
      showToast(err.message || 'Gagal menyimpan data penghuni.', 'error');
    }
  };

  const handleDeleteTenant = async (tenant: Tenant) => {
    if (!(await confirmAction(`Hapus data penghuni "${tenant.full_name}" (Kamar ${tenant.room_number})?`))) return;
    try {
      await database.deleteTenant(tenant.id);
      await database.logActivity(
        user?.name || 'Staff Lapangan',
        'DELETE_TENANT',
        `Menghapus penghuni: ${tenant.full_name} (Kamar ${tenant.room_number})`
      );
      showToast('Data penghuni berhasil dihapus.');
      await Promise.all([refetchTenants(), refetchRooms(), refetchActivityLogs()]);
    } catch (err: any) {
      showToast(err.message || 'Gagal menghapus data penghuni.', 'error');
    }
  };

  // Quick Update Maintenance Status
  const handleUpdateMaintenanceStatus = async (ticket: Maintenance, newStatus: 'open' | 'in-progress' | 'completed') => {
    // If completing ticket and cost is currently 0, offer to input cost
    if (newStatus === 'completed' && Number(ticket.cost || 0) === 0) {
      setCostModalTicket(ticket);
      setTicketCostInput('');
      setTicketCostPostToFinance(true);
      setTicketCostCreditAccount(1010);
      return;
    }

    try {
      await database.saveMaintenance({
        ...ticket,
        status: newStatus
      });
      await database.logActivity(
        user?.name || 'Staff Lapangan',
        'UPDATE_MAINTENANCE',
        `Status tiket perbaikan Kamar ${ticket.room} (${ticket.title}) diperbarui ke "${newStatus}"`
      );
      showToast(`Tiket ${ticket.title} diperbarui ke status "${newStatus}".`);
      await Promise.all([refetchMaintenance(), refetchActivityLogs()]);
    } catch (err: any) {
      showToast('Gagal memperbarui status perbaikan.', 'error');
    }
  };

  // Submit / Update Maintenance Cost & Post to Financial Reports
  const handleSaveTicketCost = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!costModalTicket) return;
    try {
      setIsSubmittingCost(true);
      const parsedCost = Number(ticketCostInput) || 0;
      const willPostToFinance = Boolean(ticketCostPostToFinance && parsedCost > 0);

      await database.saveMaintenance({
        ...costModalTicket,
        cost: parsedCost,
        status: 'completed', // auto mark as completed when final cost is settled
        post_to_finance: willPostToFinance,
        debit_account_id: 5100,
        credit_account_id: ticketCostCreditAccount || 1010
      });

      await database.logActivity(
        user?.name || 'Staff Lapangan',
        'UPDATE_MAINTENANCE_COST',
        `Biaya perbaikan Kamar ${costModalTicket.room} (${costModalTicket.title}) diselesaikan senilai Rp ${parsedCost.toLocaleString('id-ID')}${willPostToFinance ? ' [Masuk Laporan Keuangan]' : ''}`
      );

      showToast(`Biaya perbaikan Rp ${parsedCost.toLocaleString('id-ID')} tersimpan${willPostToFinance ? ' & otomatis masuk laporan keuangan!' : '.'}`);
      setCostModalTicket(null);
      await Promise.all([refetchMaintenance(), refetchActivityLogs()]);
    } catch (err: any) {
      showToast(err.message || 'Gagal menyimpan biaya perbaikan.', 'error');
    } finally {
      setIsSubmittingCost(false);
    }
  };

  // Submit Contract Extension
  const handleSubmitExtension = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedTenantForExtension) return;

    setIsSubmittingExtension(true);
    try {
      const totalAmount = Number(extensionMonthlyRate) * Number(extensionMonths);
      const orderId = `EXT-${selectedTenantForExtension.id}-${Date.now()}`;

      await database.settleContractExtension({
        tenantId: selectedTenantForExtension.id,
        extensionMonths: Number(extensionMonths),
        totalAmount,
        paymentMethod: extensionPaymentMethod,
        midtransOrderId: orderId,
        notes: extensionNotes || `Perpanjangan sewa meja staf: ${extensionMonths} bulan`
      });

      await database.logActivity(
        user?.name || 'Staff Lapangan',
        'EXTEND_CONTRACT',
        `Perpanjangan sewa: ${selectedTenantForExtension.full_name} (${extensionMonths} bulan - Rp ${totalAmount.toLocaleString('id-ID')})`
      );

      showToast(`Perpanjangan kontrak penghuni ${selectedTenantForExtension.full_name} berhasil dicatat!`);
      setShowExtensionModal(false);
      await Promise.all([refetchTenants(), refetchExtensions(), refetchRooms(), refetchActivityLogs()]);
    } catch (err: any) {
      showToast(err.message || 'Gagal memproses perpanjangan kontrak.', 'error');
    } finally {
      setIsSubmittingExtension(false);
    }
  };

  // Submit Check-In (G5: double-submit guard isCheckingIn & payment_status 'pending' until financial settlement)
  const handleSubmitCheckIn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isCheckingIn) return;
    if (!selectedRoomForCheckIn || !checkInForm.full_name || !checkInForm.phone) {
      showToast('Nama penghuni dan nomor HP wajib diisi.', 'error');
      return;
    }

    setIsCheckingIn(true);
    try {
      const propId = selectedRoomForCheckIn.property_id;
      const newTenant: Partial<Tenant> = {
        property_id: propId,
        room_number: selectedRoomForCheckIn.room_number,
        full_name: checkInForm.full_name.trim(),
        phone: checkInForm.phone.trim(),
        email: checkInForm.email.trim() || `${checkInForm.phone.trim()}@samarastay.co.id`,
        nik: checkInForm.nik.trim() || undefined,
        duration_months: Number(checkInForm.duration_months) || 1,
        start_date: todayJakarta(),
        status: 'active',
        payment_status: 'pending',
        job: 'Penghuni Kos'
      };

      await database.saveTenant(newTenant);
      
      // Update room status to occupied
      await database.saveRoom({
        ...selectedRoomForCheckIn,
        status: 'occupied',
        current_tenant_name: checkInForm.full_name.trim()
      });

      await database.logActivity(
        user?.name || 'Staff Lapangan',
        'CHECK_IN_TENANT',
        `Check-In Penghuni Baru: ${checkInForm.full_name} di Kamar ${selectedRoomForCheckIn.room_number}`
      );

      showToast(`Check-In berhasil! Kamar ${selectedRoomForCheckIn.room_number} kini terisi.`);
      setShowCheckInModal(false);
      await Promise.all([refetchRooms(), refetchTenants(), refetchActivityLogs()]);
    } catch (err: any) {
      showToast(err.message || 'Gagal memproses check-in.', 'error');
    } finally {
      setIsCheckingIn(false);
    }
  };

  // Submit Check-Out
  const handleSubmitCheckOut = async () => {
    if (!selectedTenantForCheckOut) return;

    try {
      // 1. Update tenant status to checkout
      await database.saveTenant({
        ...selectedTenantForCheckOut,
        status: 'checkout'
      });

      // 2. Find room and change status to 'available' or 'cleaning'
      const targetRoom = rooms.find(
        r => r.property_id === selectedTenantForCheckOut.property_id && 
             r.room_number === selectedTenantForCheckOut.room_number
      );

      if (targetRoom) {
        await database.saveRoom({
          ...targetRoom,
          status: 'available',
          current_tenant_name: ''
        });
      }

      await database.logActivity(
        user?.name || 'Staff Lapangan',
        'CHECK_OUT_TENANT',
        `Check-Out Penghuni: ${selectedTenantForCheckOut.full_name} dari Kamar ${selectedTenantForCheckOut.room_number}`
      );

      showToast(`Check-Out selesai untuk ${selectedTenantForCheckOut.full_name}. Kamar telah dikosongkan.`);
      setShowCheckOutModal(false);
      await Promise.all([refetchTenants(), refetchRooms(), refetchActivityLogs()]);
    } catch (err: any) {
      showToast(err.message || 'Gagal memproses check-out.', 'error');
    }
  };

  // Submit Petty Cash Request to Super Admin (Create / Update)
  const handleSubmitPettyCash = async (e: React.FormEvent) => {
    e.preventDefault();
    const amountNum = Number(pettyCashForm.amount);
    if (!amountNum || amountNum <= 0 || !pettyCashForm.purpose.trim()) {
      showToast('Harap isi nominal dan rincian keperluan kas kecil.', 'error');
      return;
    }

    setIsSubmittingPetty(true);
    try {
      const applicantName = user?.name || user?.email?.split('@')[0] || 'Staff Lapangan';
      const existingReq = editingPettyCashId ? pettyCashList.find(p => p.id === editingPettyCashId) : null;
      await database.savePettyCashRequest({
        ...(existingReq ? { id: existingReq.id, status: existingReq.status } : { status: 'pending' }),
        applicant: existingReq?.applicant || applicantName,
        amount: amountNum,
        purpose: pettyCashForm.purpose.trim(),
        date: pettyCashForm.date || todayJakarta()
      });

      await database.logActivity(
        applicantName,
        editingPettyCashId ? 'PETTY_CASH_UPDATE' : 'PETTY_CASH_REQUEST',
        `${editingPettyCashId ? 'Perubahan' : 'Pengajuan'} Kas Kecil Rp ${amountNum.toLocaleString('id-ID')} untuk ${pettyCashForm.purpose.trim()}`
      );

      showToast(editingPettyCashId ? 'Pengajuan kas kecil berhasil diperbarui!' : 'Pengajuan kas kecil berhasil terkirim ke Super Admin!');
      setShowPettyCashModal(false);
      setEditingPettyCashId(null);
      setPettyCashForm({
        amount: '',
        purpose: '',
        date: todayJakarta()
      });
      await Promise.all([refetchPettyCash(), refetchActivityLogs()]);
    } catch (err: any) {
      showToast(err.message || 'Gagal mengirim pengajuan kas kecil.', 'error');
    } finally {
      setIsSubmittingPetty(false);
    }
  };

  const handleDeletePettyCash = async (req: PettyCashRequest) => {
    if (!(await confirmAction(`Hapus pengajuan kas kecil "${req.purpose}"?`))) return;
    try {
      await database.deletePettyCashRequest(req.id);
      showToast('Pengajuan kas kecil berhasil dihapus.');
      await Promise.all([refetchPettyCash(), refetchActivityLogs()]);
    } catch (err: any) {
      showToast(err.message || 'Gagal menghapus pengajuan kas kecil.', 'error');
    }
  };

  // Submit Urgent Memo to Super Admin & Owner
  const handleSendUrgentMemo = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!urgentMemoForm.title.trim() || !urgentMemoForm.detail.trim()) {
      showToast('Judul dan pesan memo wajib diisi.', 'error');
      return;
    }

    setIsSendingMemo(true);
    try {
      const authorName = user?.name || user?.email?.split('@')[0] || 'Staff Lapangan';
      const actionType = urgentMemoForm.severity === 'critical' ? 'STAFF_MEMO_CRITICAL' : 'STAFF_MEMO_URGENT';
      const formattedLog = `[${urgentMemoForm.title.trim().toUpperCase()}] ${urgentMemoForm.detail.trim()}`;

      await database.logActivity(authorName, actionType, formattedLog);

      // Also append to shift logs for immediate visibility
      const newLog = {
        id: `memo-${Date.now()}`,
        author: `${authorName} (Memo Prioritas)`,
        time: `Hari ini, ${new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })} WIB`,
        text: formattedLog,
        urgent: true
      };
      setShiftLogs(prev => {
        const updated = [newLog, ...prev];
        try { localStorage.setItem('samara_staff_shift_logs', JSON.stringify(updated)); } catch {}
        return updated;
      });

      showToast('Memo darurat berhasil disiarkan ke Super Admin & Owner!', 'success');
      setShowUrgentMemoModal(false);
      setUrgentMemoForm({
        title: '',
        detail: '',
        severity: 'high'
      });
      await refetchActivityLogs();
    } catch (err: any) {
      showToast(err.message || 'Gagal mengirim memo darurat.', 'error');
    } finally {
      setIsSendingMemo(false);
    }
  };

  // Add Shift Handover Log
  const handleAddShiftLog = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newLogText.trim()) return;

    const authorName = user?.name || user?.email?.split('@')[0] || 'Staff Operasional';
    const actionTag = newLogUrgent ? 'STAFF_MEMO_URGENT' : 'STAFF_SHIFT_LOG';

    try {
      await database.logActivity(authorName, actionTag, newLogText.trim());
      await refetchActivityLogs();
    } catch (err) {
      console.warn('Logging activity failed:', err);
    }

    const newLog = {
      id: `log-${Date.now()}`,
      author: authorName,
      time: `Hari ini, ${new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })} WIB`,
      text: newLogText.trim(),
      urgent: newLogUrgent
    };

    setShiftLogs(prev => {
      const updated = [newLog, ...prev];
      try { localStorage.setItem('samara_staff_shift_logs', JSON.stringify(updated)); } catch {}
      return updated;
    });
    setNewLogText('');
    setNewLogUrgent(false);
    showToast(newLogUrgent 
      ? 'Peringatan penting terkirim ke Super Admin & Owner!' 
      : 'Catatan shift berhasil ditambahkan dan tersinkron ke Super Admin & Owner.'
    );
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 font-sans pb-24">
      {/* Toast Notification */}
      {toastMessage && (
        <div className={`fixed bottom-6 right-6 z-50 px-4 py-3 rounded-xl shadow-2xl flex items-center gap-2.5 text-xs font-semibold border backdrop-blur-md transition-all ${
          toastMessage.type === 'error'
            ? 'bg-rose-950/90 text-rose-200 border-rose-700/50'
            : toastMessage.type === 'info'
            ? 'bg-sky-950/90 text-sky-200 border-sky-700/50'
            : 'bg-emerald-950/90 text-emerald-200 border-emerald-700/50'
        }`}>
          {toastMessage.type === 'error' ? <AlertTriangle size={15} /> : <CheckCircle2 size={15} />}
          <span>{toastMessage.text}</span>
        </div>
      )}

      {/* Top Header Banner */}
      <header className="bg-slate-900/95 border-b border-slate-800 relative lg:sticky lg:top-[61px] z-30 backdrop-blur-md px-4 sm:px-6 lg:px-8 py-3.5 shadow-md">
        <div className="max-w-7xl mx-auto flex flex-col lg:flex-row lg:items-center justify-between gap-3.5">
          
          <div className="flex items-start sm:items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-teal-500/10 border border-teal-500/30 flex items-center justify-center text-teal-400 shadow-sm shrink-0">
              <Shield size={20} />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h1 className="font-extrabold text-white text-sm sm:text-base tracking-tight font-display">PORTAL OPERASIONAL STAFF ADMIN</h1>
                <span className="px-2 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider bg-teal-500/20 text-teal-300 border border-teal-500/30 whitespace-nowrap">
                  Front Office
                </span>
              </div>
              <p className="text-[11px] sm:text-xs text-slate-400 leading-relaxed mt-0.5">
                Pusat manajemen operasional unit kamar, resepsionis survey, check-in/out, dan tiket perbaikan harian
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 sm:gap-2.5">
            {/* Property Filter Dropdown */}
            <div className="flex items-center gap-1.5 bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-slate-300 w-full sm:w-auto">
              <Building2 size={14} className="text-teal-400 shrink-0" />
              <select
                value={selectedPropertyId}
                onChange={(e) => setSelectedPropertyId(e.target.value)}
                className="bg-transparent border-none text-xs text-white font-medium focus:outline-none cursor-pointer pr-2 w-full sm:w-auto"
              >
                <option value="all" className="bg-slate-900 text-white">Semua Gedung Kos</option>
                {properties.map(p => (
                  <option key={p.id} value={String(p.id)} className="bg-slate-900 text-white">
                    {p.name}
                  </option>
                ))}
              </select>
            </div>

            {/* Live Sync Status with Super Admin & Owner */}
            <div className="hidden 2xl:flex items-center gap-2 px-3 py-2 rounded-xl bg-teal-950/60 border border-teal-800/40 text-[11px] font-semibold text-teal-300 whitespace-nowrap shrink-0">
              <span className="w-2 h-2 rounded-full bg-teal-400 animate-pulse"></span>
              <span>Terhubung ke Super Admin & Owner</span>
            </div>

            {/* Quick Action: Urgent Memo */}
            <button
              onClick={() => setShowUrgentMemoModal(true)}
              className="px-3 py-2 rounded-xl bg-rose-500/20 hover:bg-rose-500/30 text-rose-300 border border-rose-500/30 text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer shadow-sm whitespace-nowrap shrink-0"
              title="Kirim peringatan darurat ke Super Admin & Owner"
            >
              <Megaphone size={13} />
              <span>Memo Darurat</span>
            </button>

            {/* Quick Action: Petty Cash */}
            <button
              onClick={() => setShowPettyCashModal(true)}
              className="px-3 py-2 rounded-xl bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-300 border border-emerald-500/30 text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer shadow-sm whitespace-nowrap shrink-0"
              title="Ajukan kas kecil belanja operasional"
            >
              <Wallet size={13} />
              <span>Ajukan Kas Kecil</span>
            </button>

            {/* Sync Refresh Button */}
            <button
              onClick={handleRefreshAll}
              disabled={isRefreshing}
              className="p-2 px-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white border border-slate-700 transition-all cursor-pointer flex items-center gap-1.5 text-xs font-semibold whitespace-nowrap shrink-0"
              title="Perbarui seluruh data secara realtime"
            >
              <RefreshCw size={13} className={isRefreshing ? 'animate-spin text-teal-400' : ''} />
              <span className="hidden sm:inline">Sinkron Data</span>
            </button>

            {/* Quick Action: New Maintenance */}
            <button
              onClick={() => setShowMaintenanceModal(true)}
              className="px-3 py-2 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 border border-amber-500/30 text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer shadow-sm whitespace-nowrap shrink-0"
            >
              <Wrench size={13} />
              <span>Tiket Kerusakan</span>
            </button>
          </div>
        </div>
      </header>

      {/* Main Container */}
      <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-5 sm:pt-6 space-y-6">

        {/* Operational Metrics Cards */}
        <section className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
          {/* Total Rooms */}
          <div className="bg-slate-900 border border-slate-800 rounded-2xl p-3.5 sm:p-4 flex flex-col justify-between min-w-0 overflow-hidden">
            <span className="text-[11px] font-bold text-slate-400 uppercase tracking-wider font-mono truncate">Total Kamar</span>
            <div className="mt-2 flex items-baseline justify-between flex-wrap gap-1 min-w-0">
              <span className="text-xl sm:text-2xl font-black text-white font-display tabular-nums">{roomMetrics.total}</span>
              <span className="text-[11px] font-bold text-teal-400 tabular-nums truncate">{roomMetrics.occupancyRate}% Terisi</span>
            </div>
          </div>

          {/* Occupied */}
          <div className="bg-slate-900 border border-sky-900/40 rounded-2xl p-3.5 sm:p-4 flex flex-col justify-between min-w-0 overflow-hidden">
            <span className="text-[11px] font-bold text-sky-400 uppercase tracking-wider font-mono flex items-center gap-1 min-w-0">
              <span className="w-1.5 h-1.5 rounded-full bg-sky-400 shrink-0"></span>
              <span className="truncate">Terisi (Occupied)</span>
            </span>
            <div className="mt-2 flex items-baseline justify-between flex-wrap gap-1 min-w-0">
              <span className="text-xl sm:text-2xl font-black text-sky-200 font-display tabular-nums">{roomMetrics.occupied}</span>
              <span className="text-[11px] text-slate-400 truncate">Penghuni Aktif</span>
            </div>
          </div>

          {/* Available */}
          <div className="bg-slate-900 border border-emerald-900/40 rounded-2xl p-3.5 sm:p-4 flex flex-col justify-between min-w-0 overflow-hidden">
            <span className="text-[11px] font-bold text-emerald-400 uppercase tracking-wider font-mono flex items-center gap-1 min-w-0">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 shrink-0"></span>
              <span className="truncate">Siap Huni</span>
            </span>
            <div className="mt-2 flex items-baseline justify-between flex-wrap gap-1 min-w-0">
              <span className="text-xl sm:text-2xl font-black text-emerald-200 font-display tabular-nums">{roomMetrics.available}</span>
              <span className="text-[11px] text-emerald-400 font-semibold truncate">Tersedia</span>
            </div>
          </div>

          {/* Maintenance */}
          <div className="bg-slate-900 border border-amber-900/40 rounded-2xl p-3.5 sm:p-4 flex flex-col justify-between min-w-0 overflow-hidden">
            <span className="text-[11px] font-bold text-amber-400 uppercase tracking-wider font-mono flex items-center gap-1 min-w-0">
              <span className="w-1.5 h-1.5 rounded-full bg-amber-400 shrink-0"></span>
              <span className="truncate">Perbaikan / Rusak</span>
            </span>
            <div className="mt-2 flex items-baseline justify-between flex-wrap gap-1 min-w-0">
              <span className="text-xl sm:text-2xl font-black text-amber-200 font-display tabular-nums">{roomMetrics.maintenance}</span>
              <span className="text-[11px] text-amber-400 truncate">Maintenance</span>
            </div>
          </div>

          {/* Cleaning / Reserved */}
          <div className="bg-slate-900 border border-purple-900/40 rounded-2xl p-3.5 sm:p-4 flex flex-col justify-between min-w-0 overflow-hidden">
            <span className="text-[11px] font-bold text-purple-400 uppercase tracking-wider font-mono flex items-center gap-1 min-w-0">
              <span className="w-1.5 h-1.5 rounded-full bg-purple-400 shrink-0"></span>
              <span className="truncate">Dibersihkan</span>
            </span>
            <div className="mt-2 flex items-baseline justify-between flex-wrap gap-1 min-w-0">
              <span className="text-xl sm:text-2xl font-black text-purple-200 font-display tabular-nums">{roomMetrics.cleaning}</span>
              <span className="text-[11px] text-purple-300 truncate">Siap Inspeksi</span>
            </div>
          </div>

          {/* Survey Today */}
          <div className="bg-slate-900 border border-teal-900/40 rounded-2xl p-3.5 sm:p-4 flex flex-col justify-between min-w-0 overflow-hidden">
            <span className="text-[11px] font-bold text-teal-400 uppercase tracking-wider font-mono flex items-center gap-1 min-w-0">
              <span className="w-1.5 h-1.5 rounded-full bg-teal-400 shrink-0"></span>
              <span className="truncate">Jadwal Survey</span>
            </span>
            <div className="mt-2 flex items-baseline justify-between flex-wrap gap-1 min-w-0">
              <span className="text-xl sm:text-2xl font-black text-teal-200 font-display tabular-nums">{surveys.length}</span>
              <span className="text-[11px] text-slate-400 truncate">Calon Penyewa</span>
            </div>
          </div>
        </section>

        {/* Operational Navigation Tabs & Search Toolbar */}
        <section className="flex flex-col xl:flex-row xl:items-center justify-between gap-3 bg-slate-900 border border-slate-800 rounded-2xl p-2.5">
          {/* Sub Tabs — Horizontally Scrollable Strip on Mobile/Tablet */}
          <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-1 xl:pb-0 min-w-0">
            <button
              onClick={() => setActiveTab('rooms')}
              className={`px-3.5 py-2 rounded-xl text-xs font-bold flex items-center gap-2 transition-all cursor-pointer whitespace-nowrap shrink-0 ${
                activeTab === 'rooms'
                  ? 'bg-teal-500 text-slate-950 shadow-md shadow-teal-500/20'
                  : 'text-slate-400 hover:text-white hover:bg-slate-800'
              }`}
            >
              <Bed size={15} className="shrink-0" />
              <span>Status & Kontrol Kamar</span>
              <span className="ml-1 px-1.5 py-0.2 rounded-full text-[10px] bg-slate-950/40 text-current font-black tabular-nums">
                {filteredRooms.length}
              </span>
            </button>

            <button
              onClick={() => setActiveTab('surveys')}
              className={`px-3.5 py-2 rounded-xl text-xs font-bold flex items-center gap-2 transition-all cursor-pointer whitespace-nowrap shrink-0 ${
                activeTab === 'surveys'
                  ? 'bg-teal-500 text-slate-950 shadow-md shadow-teal-500/20'
                  : 'text-slate-400 hover:text-white hover:bg-slate-800'
              }`}
            >
              <Calendar size={15} className="shrink-0" />
              <span>Buku Tamu Survey</span>
              <span className="ml-1 px-1.5 py-0.2 rounded-full text-[10px] bg-slate-950/40 text-current font-black tabular-nums">
                {filteredSurveys.length}
              </span>
            </button>

            <button
              onClick={() => setActiveTab('tenants')}
              className={`px-3.5 py-2 rounded-xl text-xs font-bold flex items-center gap-2 transition-all cursor-pointer whitespace-nowrap shrink-0 ${
                activeTab === 'tenants'
                  ? 'bg-teal-500 text-slate-950 shadow-md shadow-teal-500/20'
                  : 'text-slate-400 hover:text-white hover:bg-slate-800'
              }`}
            >
              <UserCheck size={15} className="shrink-0" />
              <span>Penghuni & Serah Kunci</span>
              <span className="ml-1 px-1.5 py-0.2 rounded-full text-[10px] bg-slate-950/40 text-current font-black tabular-nums">
                {filteredTenants.length}
              </span>
            </button>

            <button
              onClick={() => setActiveTab('maintenance')}
              className={`px-3.5 py-2 rounded-xl text-xs font-bold flex items-center gap-2 transition-all cursor-pointer whitespace-nowrap shrink-0 ${
                activeTab === 'maintenance'
                  ? 'bg-teal-500 text-slate-950 shadow-md shadow-teal-500/20'
                  : 'text-slate-400 hover:text-white hover:bg-slate-800'
              }`}
            >
              <Wrench size={15} className="shrink-0" />
              <span>Laporan Kerusakan</span>
              <span className="ml-1 px-1.5 py-0.2 rounded-full text-[10px] bg-slate-950/40 text-current font-black tabular-nums">
                {filteredMaintenance.length}
              </span>
            </button>

            <button
              onClick={() => setActiveTab('assets')}
              className={`px-3.5 py-2 rounded-xl text-xs font-bold flex items-center gap-2 transition-all cursor-pointer whitespace-nowrap shrink-0 ${
                activeTab === 'assets'
                  ? 'bg-teal-500 text-slate-950 shadow-md shadow-teal-500/20'
                  : 'text-slate-400 hover:text-white hover:bg-slate-800'
              }`}
            >
              <Box size={15} className="shrink-0" />
              <span>Aset & Pemeliharaan</span>
              <span className="ml-1 px-1.5 py-0.2 rounded-full text-[10px] bg-slate-950/40 text-current font-black tabular-nums">
                {fixedAssets.length}
              </span>
            </button>

            <button
              onClick={() => setActiveTab('petty_cash')}
              className={`px-3.5 py-2 rounded-xl text-xs font-bold flex items-center gap-2 transition-all cursor-pointer whitespace-nowrap shrink-0 ${
                activeTab === 'petty_cash'
                  ? 'bg-teal-500 text-slate-950 shadow-md shadow-teal-500/20'
                  : 'text-slate-400 hover:text-white hover:bg-slate-800'
              }`}
            >
              <Wallet size={15} className="shrink-0" />
              <span>Kas Kecil & Belanja Staf</span>
              <span className="ml-1 px-1.5 py-0.2 rounded-full text-[10px] bg-slate-950/40 text-current font-black tabular-nums">
                {pettyCashList.length}
              </span>
            </button>

            <button
              onClick={() => setActiveTab('shift_log')}
              className={`px-3.5 py-2 rounded-xl text-xs font-bold flex items-center gap-2 transition-all cursor-pointer whitespace-nowrap shrink-0 ${
                activeTab === 'shift_log'
                  ? 'bg-teal-500 text-slate-950 shadow-md shadow-teal-500/20'
                  : 'text-slate-400 hover:text-white hover:bg-slate-800'
              }`}
            >
              <FileText size={15} className="shrink-0" />
              <span>Catatan Serah Terima Shift</span>
              <span className="ml-1 px-1.5 py-0.2 rounded-full text-[10px] bg-slate-950/40 text-current font-black tabular-nums">
                {shiftLogs.length}
              </span>
            </button>
          </div>

          {/* Search Input */}
          <div className="relative w-full xl:w-64 shrink-0">
            <Search size={14} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-500" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Cari kamar / nama penghuni..."
              className="w-full h-10 xl:h-9 bg-slate-950 border border-slate-800 rounded-xl pl-9 pr-3 text-xs text-slate-100 placeholder-slate-500 outline-none focus:border-teal-500 font-medium"
            />
          </div>
        </section>

        {/* TAB 1: KONTROL & DENAH STATUS KAMAR */}
        {activeTab === 'rooms' && (
          <div className="space-y-4">
            {/* Status & Category Filter Buttons */}
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-1.5">
                  {[
                    { id: 'all', label: 'Semua Status' },
                    { id: 'available', label: 'Siap Huni (Available)', color: 'text-emerald-400' },
                    { id: 'occupied', label: 'Terisi (Occupied)', color: 'text-sky-400' },
                    { id: 'maintenance', label: 'Dalam Perbaikan', color: 'text-amber-400' },
                    { id: 'cleaning', label: 'Pembersihan / Kotor', color: 'text-purple-400' }
                  ].map(tab => (
                    <button
                      key={tab.id}
                      onClick={() => setRoomFilterStatus(tab.id)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer border ${
                        roomFilterStatus === tab.id
                          ? 'bg-slate-800 border-teal-500/50 text-white shadow-sm'
                          : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-white hover:bg-slate-900'
                      }`}
                    >
                      <span className={tab.color || ''}>{tab.label}</span>
                    </button>
                  ))}
                </div>

                <div className="text-xs text-slate-400">
                  Menampilkan <strong className="text-white">{filteredRooms.length}</strong> unit kamar
                </div>
              </div>

              {/* Kategori Kosan Filter Strip */}
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider font-mono mr-1">Kategori Kosan:</span>
                {(['all', 'Compact Kos', 'Urban hub kos', 'Companion kos'] as const).map(cat => {
                  const isActive = roomFilterKosanCategory === cat;
                  return (
                    <button
                      key={cat}
                      onClick={() => setRoomFilterKosanCategory(cat)}
                      className={`px-3 py-1 rounded-lg text-xs font-bold transition-all cursor-pointer border flex items-center gap-1.5 ${
                        isActive
                          ? 'bg-teal-500/20 border-teal-500/50 text-teal-300 shadow-sm'
                          : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-white hover:bg-slate-900'
                      }`}
                    >
                      <span>{cat === 'all' ? 'Semua Kategori Kos' : cat}</span>
                    </button>
                  );
                })}
              </div>

              {/* Room Category Filter Strip (Standard, Deluxe, Premium, Premium Plus) */}
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider font-mono mr-1">Kategori Kamar:</span>
                {(['all', 'Standard', 'Deluxe', 'Premium', 'Premium Plus'] as const).map(cat => {
                  const isActive = roomFilterType === cat;
                  return (
                    <button
                      key={cat}
                      onClick={() => setRoomFilterType(cat)}
                      className={`px-3 py-1 rounded-lg text-xs font-bold transition-all cursor-pointer border flex items-center gap-1.5 ${
                        isActive
                          ? cat === 'Premium Plus'
                            ? 'bg-gradient-to-r from-amber-500 to-yellow-500 text-slate-950 border-amber-400 shadow-sm'
                            : 'bg-teal-500/20 border-teal-500/50 text-teal-300 shadow-sm'
                          : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-white hover:bg-slate-900'
                      }`}
                    >
                      {cat === 'Premium Plus' && <Sparkles size={11} className={isActive ? 'text-slate-950' : 'text-amber-400'} />}
                      <span>{cat === 'all' ? 'Semua Kategori' : cat}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Room Cards Grid */}
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4">
              {filteredRooms.map(room => {
                const propertyName = properties.find(p => p.id === room.property_id)?.name || 'Samara Stay';
                const isOccupied = room.status === 'occupied';
                const isAvailable = room.status === 'available';
                const isMaintenance = room.status === 'maintenance';
                const isCleaning = room.status === 'cleaning';

                // Find active tenant in this room
                const tenantInRoom = tenants.find(
                  t => t.property_id === room.property_id && 
                       t.room_number.toLowerCase() === room.room_number.toLowerCase() &&
                       t.status === 'active'
                );

                return (
                  <div 
                    key={room.id}
                    className={`bg-slate-900 rounded-2xl border p-4 flex flex-col justify-between transition-all duration-200 hover:border-slate-700 shadow-lg min-w-0 overflow-hidden ${
                      isOccupied 
                        ? 'border-sky-900/50' 
                        : isAvailable 
                        ? 'border-emerald-900/50' 
                        : isMaintenance 
                        ? 'border-amber-900/50'
                        : 'border-purple-900/50'
                    }`}
                  >
                    <div className="min-w-0">
                      {/* Card Header: Room Number, Category & Status Badge */}
                      <div className="flex items-start justify-between gap-2 min-w-0">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <h3 className="font-extrabold text-lg sm:text-xl text-white font-display tracking-tight tabular-nums">
                              Kamar {room.room_number}
                            </h3>
                            <span className={`px-2 py-0.5 rounded-md text-[9px] font-black uppercase tracking-wider font-mono border shrink-0 ${
                              room.room_type === 'Premium Plus'
                                ? 'bg-gradient-to-r from-amber-500/20 to-yellow-500/20 text-amber-300 border-amber-500/40'
                                : room.room_type === 'Premium'
                                  ? 'bg-teal-500/15 text-teal-300 border-teal-500/30'
                                  : room.room_type === 'Deluxe'
                                    ? 'bg-indigo-500/15 text-indigo-300 border-indigo-500/30'
                                    : 'bg-slate-800 text-slate-300 border-slate-700'
                            }`}>
                              {room.room_type || 'Standard'}
                            </span>
                            <span className="text-[10px] text-slate-400 font-mono shrink-0">
                              Lt. {room.floor || 1}
                            </span>
                          </div>
                          <p className="text-[11px] text-slate-400 truncate mt-0.5">
                            {propertyName}
                          </p>
                        </div>

                        <span className={`px-2 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider border shrink-0 ${
                          isOccupied
                            ? 'bg-sky-500/10 text-sky-400 border-sky-500/30'
                            : isAvailable
                            ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/30'
                            : isMaintenance
                            ? 'bg-amber-500/10 text-amber-400 border-amber-500/30'
                            : 'bg-purple-500/10 text-purple-400 border-purple-500/30'
                        }`}>
                          {room.status === 'occupied' ? 'Terisi' : room.status === 'available' ? 'Siap Huni' : room.status === 'maintenance' ? 'Perbaikan' : 'Cleaning'}
                        </span>
                      </div>

                      {/* Room Occupant Information */}
                      <div className="mt-3.5 bg-slate-950 rounded-xl p-3 border border-slate-850 space-y-1.5 text-xs min-w-0 overflow-hidden">
                        {isOccupied ? (
                          <>
                            <div className="flex items-center justify-between gap-2 text-slate-300 min-w-0">
                              <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 shrink-0">Penghuni:</span>
                              <span className="font-bold text-white truncate">
                                {room.current_tenant_name || tenantInRoom?.full_name || 'Penghuni Aktif'}
                              </span>
                            </div>

                            {tenantInRoom && (
                              <div className="flex items-center justify-between gap-2 pt-1 border-t border-slate-900 min-w-0">
                                <span className="text-[10px] text-slate-400 shrink-0">Masa Sewa:</span>
                                <span className="font-mono text-[11px] text-teal-400 tabular-nums shrink-0">
                                  {tenantInRoom.duration_months} Bulan
                                </span>
                              </div>
                            )}

                            {tenantInRoom?.phone && (
                              <button
                                onClick={() => handleOpenWhatsApp(
                                  tenantInRoom.phone, 
                                  `Halo Kak ${tenantInRoom.full_name}, kami dari staf pengelola ${propertyName} mengonfirmasi terkait unit Kamar ${room.room_number}.`
                                )}
                                className="w-full mt-1.5 py-1.5 px-2 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-400 rounded-lg text-[11px] font-bold flex items-center justify-center gap-1.5 transition-colors cursor-pointer border border-emerald-500/20"
                              >
                                <Phone size={11} />
                                <span>Hubungi WhatsApp</span>
                              </button>
                            )}
                          </>
                        ) : (
                          <div className="py-2 text-center text-slate-400">
                            <span className="text-xs font-medium">Unit kamar kosong / tidak ada penghuni</span>
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Quick Operational Actions */}
                    <div className="mt-4 pt-3 border-t border-slate-800 flex items-center justify-between gap-2">
                      {/* Change Status & Category Button */}
                      <button
                        onClick={() => {
                          setSelectedRoomForStatus(room);
                          setNewRoomStatus(room.status);
                          setNewRoomType(room.room_type || 'Standard');
                        }}
                        className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white text-[11px] font-semibold flex items-center gap-1 transition-colors cursor-pointer border border-slate-700"
                        title="Ubah status ketersediaan & kategori kamar"
                      >
                        <ArrowRightLeft size={11} />
                        <span>Status</span>
                      </button>

                      {/* Check-In / Check-Out Action */}
                      {isAvailable && (
                        <button
                          onClick={() => {
                            setSelectedRoomForCheckIn(room);
                            setCheckInForm({
                              full_name: '',
                              phone: '',
                              email: '',
                              nik: '',
                              duration_months: 1,
                              key_received: true,
                              smartcard_given: true,
                              room_inspection_done: true,
                              notes: 'Kunci fisik & smart card diserahkan saat check-in.'
                            });
                            setShowCheckInModal(true);
                          }}
                          className="px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-bold flex items-center gap-1 transition-colors cursor-pointer shadow-sm"
                        >
                          <DoorOpen size={12} />
                          <span>Check-In</span>
                        </button>
                      )}

                      {isOccupied && tenantInRoom && (
                        <button
                          onClick={() => {
                            setSelectedTenantForCheckOut(tenantInRoom);
                            setShowCheckOutModal(true);
                          }}
                          className="px-2.5 py-1.5 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 text-rose-300 border border-rose-500/30 text-[11px] font-bold flex items-center gap-1 transition-colors cursor-pointer"
                        >
                          <UserX size={12} />
                          <span>Check-Out</span>
                        </button>
                      )}

                      {/* Report Damage */}
                      <button
                        onClick={() => {
                          setMaintenanceForm({
                            property_id: room.property_id,
                            room: room.room_number,
                            title: `Perbaikan Kamar ${room.room_number}`,
                            priority: 'Normal',
                            desc_field: '',
                            tech: 'Teknisi In-House',
                            reported_by: user?.name || 'Staff Lapangan',
                            cost: '',
                            post_to_finance: true,
                            credit_account_id: 1010
                          });
                          setShowMaintenanceModal(true);
                        }}
                        className="p-1.5 rounded-lg bg-slate-800 hover:bg-amber-500/20 text-slate-400 hover:text-amber-400 transition-colors cursor-pointer"
                        title="Laporkan kerusakan unit ini"
                      >
                        <Wrench size={13} />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* TAB 2: BUKU TAMU & JADWAL SURVEY */}
        {activeTab === 'surveys' && (
          <div className="bg-slate-900 border border-slate-800 rounded-3xl overflow-hidden shadow-xl">
            <div className="p-4 sm:p-6 border-b border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-black text-white uppercase tracking-wider font-display flex items-center gap-2">
                  <Calendar size={18} className="text-teal-400" />
                  <span>Daftar Pemesan Jadwal Survey Kamar</span>
                </h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  Verifikasi kedatangan tamu survey langsung di meja resepsionis kos
                </p>
              </div>

              <div className="flex items-center gap-3">
                <span className="text-xs text-slate-400">
                  Total: <strong className="text-white">{filteredSurveys.length}</strong> Reservasi Survey
                </span>
                <button
                  onClick={() => {
                    setEditingSurveyId(null);
                    setSurveyForm({
                      property_id: properties[0]?.id || 1,
                      tenant_name: '',
                      phone: '',
                      email: '',
                      room_number: '',
                      survey_date: todayJakarta(),
                      survey_time_slot: '10:00 - 12:00 WIB',
                      dp_amount: '0',
                      payment_method: 'Tanpa DP',
                      status: 'survey_confirmed'
                    });
                    setShowSurveyModal(true);
                  }}
                  className="px-3.5 py-2 rounded-xl bg-teal-600 hover:bg-teal-500 text-white font-bold text-xs flex items-center gap-1.5 transition-colors cursor-pointer shadow-md"
                >
                  <Plus size={14} />
                  <span>Jadwalkan Survey</span>
                </button>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="bg-slate-950 text-slate-400 font-mono text-[11px] uppercase tracking-wider border-b border-slate-800">
                    <th className="py-3 px-4">Calon Penyewa</th>
                    <th className="py-3 px-4">Unit & Gedung</th>
                    <th className="py-3 px-4">Jadwal Kunjungan</th>
                    <th className="py-3 px-4">DP Survey</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-4 text-right">Aksi Resepsionis</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {filteredSurveys.map(s => {
                    const propertyName = properties.find(p => p.id === s.property_id)?.name || 'Samara Stay';
                    const isPending = s.status === 'pending_payment' || (s.status as string) === 'pending';
                    const isConfirmed = s.status === 'survey_confirmed' || (s.status as string) === 'confirmed';
                    const isDone =
                      s.status === 'survey_completed' ||
                      s.status === 'converted_to_booking' ||
                      (s.status as string) === 'done' ||
                      (s.status as string) === 'completed';
                    const isActionBusy = surveyActionId !== null && String(surveyActionId) === String(s.id);

                    return (
                      <tr key={s.id} className="hover:bg-slate-850/50 transition-colors">
                        <td className="py-3.5 px-4">
                          <div className="font-bold text-white text-sm">{s.tenant_name}</div>
                          <div className="text-[11px] text-slate-400 font-mono">{s.phone}</div>
                          {s.email && <div className="text-[10px] text-slate-400">{s.email}</div>}
                        </td>
                        <td className="py-3.5 px-4">
                          <div className="font-bold text-teal-300">Kamar {s.room_number || 'Sembarang'}</div>
                          <div className="text-[11px] text-slate-400">{propertyName}</div>
                        </td>
                        <td className="py-3.5 px-4">
                          <div className="font-medium text-slate-200">{s.survey_date || 'Hari ini'}</div>
                          <div className="text-[11px] text-teal-400 font-mono">{s.survey_time_slot || 'Jam kerja'}</div>
                        </td>
                        <td className="py-3.5 px-4">
                          <div className="font-mono font-bold text-slate-200">
                            {Number(s.dp_amount) > 0 ? `Rp ${Number(s.dp_amount).toLocaleString('id-ID')}` : 'Gratis'}
                          </div>
                          <div className="text-[10px] text-slate-400">{s.payment_method || 'Tanpa DP'}</div>
                        </td>
                        <td className="py-3.5 px-4">
                          <span className={`px-2 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider border ${
                            isDone 
                              ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/30'
                              : isConfirmed
                              ? 'bg-teal-500/10 text-teal-400 border-teal-500/30'
                              : 'bg-amber-500/10 text-amber-400 border-amber-500/30'
                          }`}>
                            {s.status}
                          </span>
                        </td>
                        <td className="py-3.5 px-4 text-right">
                          <div className="flex items-center justify-end gap-2">
                            {/* WhatsApp Button */}
                            <button
                              onClick={() => handleOpenWhatsApp(
                                s.phone,
                                `Halo Kak ${s.tenant_name}, kami dari pengelola ${propertyName} mengonfirmasi jadwal survey kamar kos Anda pada ${s.survey_date} jam ${s.survey_time_slot}. Apakah jadwal tersebut sesuai?`
                              )}
                              className="p-1.5 rounded-lg bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-400 border border-emerald-500/20 transition-colors cursor-pointer"
                              title="Chat WhatsApp calon penyewa"
                            >
                              <Phone size={13} />
                            </button>

                            {/* Mark Confirmed / Done (G5: real survey status & double-submit guard surveyActionId) */}
                            {isPending && (
                              <button
                                disabled={surveyActionId !== null}
                                onClick={async () => {
                                  if (surveyActionId !== null) return;
                                  setSurveyActionId(s.id);
                                  try {
                                    await database.saveSurvey({ ...s, status: 'survey_confirmed' });
                                    showToast(`Survey ${s.tenant_name} dikonfirmasi.`);
                                    await refetchSurveys();
                                  } catch (err: any) {
                                    showToast(err?.message || 'Gagal mengonfirmasi survey.', 'error');
                                  } finally {
                                    setSurveyActionId(null);
                                  }
                                }}
                                className="px-2.5 py-1 rounded-lg bg-teal-600 hover:bg-teal-500 text-white font-bold text-[11px] transition-colors cursor-pointer disabled:opacity-50"
                              >
                                {isActionBusy ? 'Memproses...' : 'Konfirmasi'}
                              </button>
                            )}

                            {isConfirmed && (
                              <button
                                disabled={surveyActionId !== null}
                                onClick={async () => {
                                  if (surveyActionId !== null) return;
                                  setSurveyActionId(s.id);
                                  try {
                                    await database.saveSurvey({ ...s, status: 'survey_completed' });
                                    showToast(`Survey ${s.tenant_name} ditandai selesai.`);
                                    await refetchSurveys();
                                  } catch (err: any) {
                                    showToast(err?.message || 'Gagal menyelesaikan survey.', 'error');
                                  } finally {
                                    setSurveyActionId(null);
                                  }
                                }}
                                className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-[11px] transition-colors cursor-pointer disabled:opacity-50"
                              >
                                {isActionBusy ? 'Memproses...' : 'Selesai'}
                              </button>
                            )}

                            {/* Edit Survey Button */}
                            <button
                              onClick={() => {
                                setEditingSurveyId(s.id);
                                setSurveyForm({
                                  property_id: s.property_id || properties[0]?.id || 1,
                                  tenant_name: s.tenant_name || '',
                                  phone: s.phone || '',
                                  email: s.email || '',
                                  room_number: s.room_number || '',
                                  survey_date: s.survey_date || todayJakarta(),
                                  survey_time_slot: s.survey_time_slot || '10:00 - 12:00 WIB',
                                  dp_amount: String(s.dp_amount || 0),
                                  payment_method: s.payment_method || 'Tanpa DP',
                                  status: s.status || 'survey_confirmed'
                                });
                                setShowSurveyModal(true);
                              }}
                              className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white border border-slate-700 transition-colors cursor-pointer"
                              title="Edit jadwal survey"
                            >
                              <Edit size={13} />
                            </button>

                            {/* Delete Survey Button */}
                            <button
                              onClick={() => handleDeleteSurvey(s)}
                              className="p-1.5 rounded-lg bg-slate-800 hover:bg-rose-900/40 text-slate-400 hover:text-rose-400 border border-slate-700 transition-colors cursor-pointer"
                              title="Hapus jadwal survey"
                            >
                              <Trash2 size={13} />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}

                  {filteredSurveys.length === 0 && (
                    <tr>
                      <td colSpan={6} className="py-8 text-center text-slate-400">
                        Tidak ada data jadwal survey saat ini.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* TAB 3: DAFTAR PENGHUNI & SERAH TERIMA KUNCI */}
        {activeTab === 'tenants' && (
          <div className="bg-slate-900 border border-slate-800 rounded-3xl overflow-hidden shadow-xl">
            <div className="p-4 sm:p-6 border-b border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-black text-white uppercase tracking-wider font-display flex items-center gap-2">
                  <UserCheck size={18} className="text-teal-400" />
                  <span>Direktori Penghuni Kos Aktif</span>
                </h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  Kontrol kontrak sewa, kontak darurat, check-in serah terima kunci, dan perpanjangan sewa
                </p>
              </div>

              <div className="flex items-center gap-3">
                <span className="text-xs text-slate-400">
                  Total: <strong className="text-white">{filteredTenants.length}</strong> Penghuni
                </span>
                <button
                  onClick={() => {
                    setEditingTenantId(null);
                    setTenantForm({
                      property_id: properties[0]?.id || 1,
                      full_name: '',
                      phone: '',
                      email: '',
                      nik: '',
                      job: 'Karyawan Swasta',
                      room_number: '',
                      start_date: todayJakarta(),
                      duration_months: 1,
                      status: 'active',
                      payment_status: 'paid'
                    });
                    setShowTenantModal(true);
                  }}
                  className="px-3.5 py-2 rounded-xl bg-teal-600 hover:bg-teal-500 text-white font-bold text-xs flex items-center gap-1.5 transition-colors cursor-pointer shadow-md"
                >
                  <Plus size={14} />
                  <span>Tambah Penghuni</span>
                </button>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="bg-slate-950 text-slate-400 font-mono text-[11px] uppercase tracking-wider border-b border-slate-800">
                    <th className="py-3 px-4">Penghuni Kos</th>
                    <th className="py-3 px-4">Kamar & Gedung</th>
                    <th className="py-3 px-4">Masa Kontrak</th>
                    <th className="py-3 px-4">Status Pembayaran</th>
                    <th className="py-3 px-4 text-right">Aksi Operasional</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {filteredTenants.map(t => {
                    const propertyName = properties.find(p => p.id === t.property_id)?.name || 'Samara Stay';
                    const isActive = t.status === 'active';

                    return (
                      <tr key={t.id} className="hover:bg-slate-850/50 transition-colors">
                        <td className="py-3.5 px-4">
                          <div className="font-bold text-white text-sm">{t.full_name}</div>
                          <div className="text-[11px] text-slate-400 font-mono">{t.phone}</div>
                          {t.job && <div className="text-[10px] text-slate-400">{t.job}</div>}
                        </td>
                        <td className="py-3.5 px-4">
                          <div className="font-extrabold text-teal-300 text-sm">Kamar {t.room_number}</div>
                          <div className="text-[11px] text-slate-400">{propertyName}</div>
                        </td>
                        <td className="py-3.5 px-4">
                          <div className="font-semibold text-slate-200">
                            Mulai: {t.start_date || 'Tidak tercatat'}
                          </div>
                          <div className="text-[11px] text-teal-400 font-mono">
                            Durasi: {t.duration_months} Bulan
                          </div>
                        </td>
                        <td className="py-3.5 px-4">
                          <span className={`px-2 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider border ${
                            t.payment_status === 'paid'
                              ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/30'
                              : 'bg-amber-500/10 text-amber-400 border-amber-500/30'
                          }`}>
                            {t.payment_status === 'paid' ? 'Lunas' : 'Tertunda'}
                          </span>
                        </td>
                        <td className="py-3.5 px-4 text-right">
                          <div className="flex items-center justify-end gap-2">
                            {/* WhatsApp Button */}
                            <button
                              onClick={() => handleOpenWhatsApp(
                                t.phone,
                                `Halo Kak ${t.full_name}, kami dari staf pengelola Samara Stay Kamar ${t.room_number}. Ada yang bisa kami bantu mengenai kenyamanan hunian Anda?`
                              )}
                              className="p-1.5 rounded-lg bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-400 border border-emerald-500/20 transition-colors cursor-pointer"
                              title="Chat WhatsApp penghuni"
                            >
                              <Phone size={13} />
                            </button>

                            {/* Extension Button */}
                            <button
                              onClick={() => {
                                setSelectedTenantForExtension(t);
                                setExtensionMonths(1);
                                setExtensionMonthlyRate(1800000);
                                setShowExtensionModal(true);
                              }}
                              className="px-2.5 py-1 rounded-lg bg-teal-600 hover:bg-teal-500 text-white font-bold text-[11px] transition-colors cursor-pointer"
                            >
                              Perpanjang
                            </button>

                            {/* Check-Out Button */}
                            {isActive && (
                              <button
                                onClick={() => {
                                  setSelectedTenantForCheckOut(t);
                                  setShowCheckOutModal(true);
                                }}
                                className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-rose-900/40 text-rose-300 border border-slate-700 hover:border-rose-700/50 font-bold text-[11px] transition-colors cursor-pointer"
                              >
                                Check-Out
                              </button>
                            )}

                            {/* Edit Tenant Button */}
                            <button
                              onClick={() => {
                                setEditingTenantId(t.id);
                                setTenantForm({
                                  property_id: t.property_id || properties[0]?.id || 1,
                                  full_name: t.full_name || '',
                                  phone: t.phone || '',
                                  email: t.email || '',
                                  nik: t.nik || '',
                                  job: t.job || 'Karyawan Swasta',
                                  room_number: t.room_number || '',
                                  start_date: t.start_date || todayJakarta(),
                                  duration_months: t.duration_months || 1,
                                  status: t.status || 'active',
                                  payment_status: t.payment_status || 'paid'
                                });
                                setShowTenantModal(true);
                              }}
                              className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white border border-slate-700 transition-colors cursor-pointer"
                              title="Edit data penghuni"
                            >
                              <Edit size={13} />
                            </button>

                            {/* Delete Tenant Button */}
                            <button
                              onClick={() => handleDeleteTenant(t)}
                              className="p-1.5 rounded-lg bg-slate-800 hover:bg-rose-900/40 text-slate-400 hover:text-rose-400 border border-slate-700 transition-colors cursor-pointer"
                              title="Hapus data penghuni"
                            >
                              <Trash2 size={13} />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}

                  {filteredTenants.length === 0 && (
                    <tr>
                      <td colSpan={5} className="py-8 text-center text-slate-400">
                        Tidak ada data penghuni kos aktif yang cocok.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* TAB 4: LAPORAN KERUSAKAN & MAINTENANCE */}
        {activeTab === 'maintenance' && (
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-base font-black text-white uppercase tracking-wider font-display flex items-center gap-2">
                  <Wrench size={18} className="text-teal-400" />
                  <span>Tiket Pemeliharaan & Kerusakan Kamar</span>
                </h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  Pantau dan perbarui keluhan fasilitas AC, listrik, air, dan sanitasi
                </p>
              </div>

              <button
                onClick={() => {
                  setEditingMaintenanceId(null);
                  setMaintenanceForm({
                    property_id: properties[0]?.id || 1,
                    room: '',
                    title: '',
                    priority: 'Normal',
                    desc_field: '',
                    tech: 'Teknisi In-House',
                    reported_by: '',
                    cost: '',
                    post_to_finance: true,
                    credit_account_id: 1010
                  });
                  setShowMaintenanceModal(true);
                }}
                className="px-3.5 py-2 rounded-xl bg-teal-600 hover:bg-teal-500 text-white font-bold text-xs flex items-center gap-1.5 transition-colors cursor-pointer shadow-md"
              >
                <Plus size={14} />
                <span>Buat Tiket Baru</span>
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {filteredMaintenance.map(item => {
                const propertyName = properties.find(p => p.id === item.property_id)?.name || 'Samara Stay';
                const isOpen = item.status === 'open';
                const isInProgress = item.status === 'in-progress';
                const isCompleted = item.status === 'completed';

                return (
                  <div 
                    key={item.id}
                    className="bg-slate-900 border border-slate-800 rounded-2xl p-4 flex flex-col justify-between shadow-lg hover:border-slate-700 transition-all"
                  >
                    <div>
                      <div className="flex items-start justify-between gap-2">
                        <span className={`px-2 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider border ${
                          item.priority === 'Critical'
                            ? 'bg-rose-500/10 text-rose-400 border-rose-500/30'
                            : item.priority === 'High'
                            ? 'bg-amber-500/10 text-amber-400 border-amber-500/30'
                            : 'bg-slate-800 text-slate-300 border-slate-700'
                        }`}>
                          Prioritas {item.priority}
                        </span>

                        <span className={`px-2 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider border ${
                          isCompleted
                            ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/30'
                            : isInProgress
                            ? 'bg-teal-500/10 text-teal-400 border-teal-500/30'
                            : 'bg-amber-500/10 text-amber-400 border-amber-500/30'
                        }`}>
                          {item.status}
                        </span>
                      </div>

                      <h3 className="font-bold text-white text-base mt-2.5 font-display">{item.title}</h3>
                      <div className="flex items-center gap-2 text-xs text-teal-400 font-bold mt-1">
                        <span>Kamar {item.room}</span>
                        <span className="text-slate-600">•</span>
                        <span className="text-slate-400 font-normal">{propertyName}</span>
                      </div>

                      {item.desc_field && (
                        <p className="text-xs text-slate-300 mt-2 bg-slate-950 p-2.5 rounded-xl border border-slate-850 leading-relaxed">
                          {item.desc_field}
                        </p>
                      )}

                      {/* Detail Teknisi dan Siapa yang Melaporkan */}
                      <div className="mt-3 grid grid-cols-2 gap-2 text-xs bg-slate-950 p-2.5 rounded-xl border border-slate-850">
                        <div>
                          <span className="text-[10px] text-slate-400 font-bold uppercase block tracking-wider font-mono">
                            Teknisi:
                          </span>
                          <span className="font-bold text-slate-200 truncate block mt-0.5" title={item.tech || 'Teknisi In-House'}>
                            {item.tech || 'Teknisi In-House'}
                          </span>
                        </div>
                        <div>
                          <span className="text-[10px] text-slate-400 font-bold uppercase block tracking-wider font-mono">
                            Pelapor:
                          </span>
                          <span className="font-bold text-teal-300 truncate block mt-0.5" title={item.reported_by || 'Staf Operasional'}>
                            {item.reported_by || 'Staf Operasional'}
                          </span>
                        </div>
                      </div>

                      <div className="mt-2 flex items-center justify-between text-[11px] text-slate-400 font-mono">
                        <span>Tgl: <strong className="text-slate-300">{item.date}</strong></span>
                        {Number(item.cost) > 0 ? (
                          <div className="text-right">
                            <span className="text-amber-300 font-bold">Rp {Number(item.cost).toLocaleString('id-ID')}</span>
                            <span className="ml-1 px-1.5 py-0.5 rounded text-[9px] font-bold bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">
                              Laporan Keuangan
                            </span>
                          </div>
                        ) : (
                          <span className="text-slate-500">Belum ada estimasi biaya</span>
                        )}
                      </div>
                    </div>

                    {/* Maintenance Action Buttons: Tombol Proses, Biaya, dan Selesai */}
                    <div className="mt-4 pt-3 border-t border-slate-800 flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        {/* Tombol Proses */}
                        <button
                          disabled={isInProgress}
                          onClick={() => handleUpdateMaintenanceStatus(item, 'in-progress')}
                          className={`px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer ${
                            isInProgress
                              ? 'bg-blue-600 text-white shadow-xs cursor-default'
                              : 'bg-slate-800 hover:bg-blue-600/30 text-blue-300 border border-blue-500/30'
                          }`}
                          title="Klik untuk memproses perbaikan ini"
                        >
                          <Wrench size={12} />
                          <span>{isInProgress ? 'Diproses' : 'Proses'}</span>
                        </button>

                        {/* Tombol Input/Ubah Biaya & Masuk Keuangan */}
                        <button
                          onClick={() => {
                            setCostModalTicket(item);
                            setTicketCostInput(item.cost ? String(item.cost) : '');
                            setTicketCostPostToFinance(true);
                            setTicketCostCreditAccount(1010);
                          }}
                          className="px-2.5 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1 bg-slate-800 hover:bg-teal-600/30 text-teal-300 border border-teal-500/30 transition-all cursor-pointer"
                          title="Input atau perbarui biaya perbaikan & otomatis catat ke laporan keuangan"
                        >
                          <DollarSign size={12} />
                          <span>{Number(item.cost) > 0 ? 'Biaya: Rp ' + Number(item.cost).toLocaleString('id-ID') : 'Input Biaya'}</span>
                        </button>

                        {/* Tombol Selesai */}
                        <button
                          disabled={isCompleted}
                          onClick={() => handleUpdateMaintenanceStatus(item, 'completed')}
                          className={`px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer ${
                            isCompleted
                              ? 'bg-emerald-600 text-white shadow-xs cursor-default'
                              : 'bg-emerald-600/20 hover:bg-emerald-600 text-emerald-300 hover:text-white border border-emerald-500/30'
                          }`}
                          title="Klik jika perbaikan telah rampung/selesai"
                        >
                          <CheckCircle2 size={12} />
                          <span>{isCompleted ? 'Selesai' : 'Selesai'}</span>
                        </button>
                      </div>

                      <div className="flex items-center gap-1.5">
                        {isCompleted && (
                          <button
                            onClick={() => handleUpdateMaintenanceStatus(item, 'open')}
                            className="text-[10px] text-slate-500 hover:text-slate-300 underline cursor-pointer mr-1"
                            title="Buka kembali jika masih bermasalah"
                          >
                            Buka Kembali
                          </button>
                        )}
                        <button
                          onClick={() => {
                            setEditingMaintenanceId(item.id);
                            setMaintenanceForm({
                              property_id: item.property_id || properties[0]?.id || 1,
                              room: item.room || '',
                              title: item.title || '',
                              priority: item.priority || 'Normal',
                              desc_field: item.desc_field || '',
                              tech: item.tech || 'Teknisi In-House',
                              reported_by: item.reported_by || '',
                              cost: item.cost || '',
                              post_to_finance: false,
                              credit_account_id: 1010
                            });
                            setShowMaintenanceModal(true);
                          }}
                          className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white border border-slate-700 transition-colors cursor-pointer"
                          title="Edit tiket perbaikan"
                        >
                          <Edit size={12} />
                        </button>
                        <button
                          onClick={() => handleDeleteMaintenanceTicket(item)}
                          className="p-1.5 rounded-lg bg-slate-800 hover:bg-rose-900/40 text-slate-400 hover:text-rose-400 border border-slate-700 transition-colors cursor-pointer"
                          title="Hapus tiket perbaikan"
                        >
                          <Trash2 size={12} />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}

              {filteredMaintenance.length === 0 && (
                <div className="col-span-full py-12 text-center text-slate-400 bg-slate-900 border border-slate-800 rounded-3xl">
                  Tidak ada laporan kerusakan atau tiket maintenance aktif.
                </div>
              )}
            </div>
          </div>
        )}

        {/* TAB ASSETS: LIST ASSET & JANGKA WAKTU PEMELIHARAAN */}
        {activeTab === 'assets' && (
          <div className="space-y-4">
            <AssetManagementSection
              assets={fixedAssets}
              properties={properties}
              selectedPropertyId={selectedPropertyId}
              readOnly={false}
              userRole="staff"
              onRefresh={refetchFixedAssets}
              showToast={(msg, type) => setToastMessage({ text: msg, type: type || 'info' })}
            />
          </div>
        )}

        {/* TAB 5: BUKU LOG OPERASIONAL & SERAH TERIMA SHIFT */}
        {activeTab === 'shift_log' && (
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

              <form onSubmit={handleAddShiftLog} className="space-y-3">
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
                  {activityLogs.filter(l => l.action.includes('STAFF_') || l.action.includes('SHIFT') || l.action.includes('MEMO')).length + shiftLogs.length} Catatan Aktif
                </span>
              </div>

              <div className="space-y-3 max-h-[500px] overflow-y-auto pr-1">
                {/* Live Activity Logs with action matching shift/memo */}
                {activityLogs
                  .filter(l => l.action.includes('STAFF_') || l.action.includes('SHIFT') || l.action.includes('MEMO'))
                  .map(log => {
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
                            <span className={`px-2 py-0.5 rounded-full text-[9px] font-black uppercase tracking-wider ${
                              isUrgent 
                                ? 'bg-rose-500/20 text-rose-400 border border-rose-500/30 animate-pulse' 
                                : 'bg-teal-500/10 text-teal-400 border border-teal-500/20'
                            }`}>
                              {isUrgent ? 'URGENT MEMO' : 'LIVE SYNC'}
                            </span>
                          </div>
                          <div className="flex items-center gap-2">
                            <span className="text-[10px] text-slate-400 font-mono">
                              {new Date(log.created_at).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })} WIB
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
                        <p className="text-xs mt-2 leading-relaxed text-slate-200 font-medium">
                          {log.details}
                        </p>
                      </div>
                    );
                  })}

                {shiftLogs.map(log => (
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
                            setShiftLogs(prev => {
                              const updated = prev.filter(item => item.id !== log.id);
                              try { localStorage.setItem('samara_staff_shift_logs', JSON.stringify(updated)); } catch {}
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

                    <p className="text-xs mt-2 leading-relaxed text-slate-200 font-medium">
                      {log.text}
                    </p>
                  </div>
                ))}

                {activityLogs.filter(l => l.action.includes('STAFF_') || l.action.includes('SHIFT') || l.action.includes('MEMO')).length === 0 && shiftLogs.length === 0 && (
                  <div className="text-center py-12 text-slate-500 bg-slate-950/40 rounded-2xl border border-dashed border-slate-800 p-6">
                    <FileText size={32} className="mx-auto mb-2 opacity-30 text-slate-400" />
                    <p className="text-xs font-bold text-slate-300">Belum ada catatan serah terima shift</p>
                    <p className="text-[11px] text-slate-500 mt-1">Gunakan formulir di sebelah kiri untuk meninggalkan catatan ke shift berikutnya atau kirim memo darurat.</p>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* TAB 5: KAS KECIL & BELANJA OPERASIONAL STAF */}
        {activeTab === 'petty_cash' && (
          <div className="space-y-6">
            {/* Header Banner */}
            <div className="bg-slate-900 border border-slate-800 rounded-3xl p-5 sm:p-6 shadow-xl flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
              <div>
                <div className="flex items-center gap-2">
                  <span className="text-[10px] text-emerald-400 bg-emerald-950/60 border border-emerald-800/60 font-bold uppercase font-mono tracking-wider px-2.5 py-0.5 rounded-full">
                    Finance Integration
                  </span>
                </div>
                <h2 className="text-lg font-black text-white uppercase tracking-wider font-display mt-1 flex items-center gap-2">
                  <Wallet size={20} className="text-emerald-400" />
                  <span>Pengajuan Kas Kecil Staf & Biaya Operasional</span>
                </h2>
                <p className="text-xs text-slate-400 mt-1 max-w-2xl">
                  Ajukan dana kas kecil untuk pembelian darurat kos (lampu, kebersihan, servis cepat). Terhubung langsung ke <strong>Super Admin</strong> untuk persetujuan & pencatatan jurnal umum otomatis.
                </p>
              </div>

              <button
                onClick={() => {
                  setEditingPettyCashId(null);
                  setPettyCashForm({
                    amount: '',
                    purpose: '',
                    date: todayJakarta()
                  });
                  setShowPettyCashModal(true);
                }}
                className="px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs flex items-center gap-2 transition-all shadow-md cursor-pointer shrink-0"
              >
                <Plus size={14} />
                <span>Buat Pengajuan Kas Kecil</span>
              </button>
            </div>

            {/* Metrics */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
              <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4">
                <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider font-mono">Total Pengajuan</span>
                <div className="text-xl font-black text-white font-display mt-1">{pettyCashList.length}</div>
              </div>

              <div className="bg-slate-900 border border-amber-900/40 rounded-2xl p-4">
                <span className="text-[10px] font-bold text-amber-400 uppercase tracking-wider font-mono flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full bg-amber-400 animate-pulse"></span>
                  Menunggu Persetujuan
                </span>
                <div className="text-xl font-black text-amber-300 font-display mt-1">
                  {pettyCashList.filter(r => r.status === 'pending').length}
                </div>
              </div>

              <div className="bg-slate-900 border border-emerald-900/40 rounded-2xl p-4">
                <span className="text-[10px] font-bold text-emerald-400 uppercase tracking-wider font-mono flex items-center gap-1.5">
                  <CheckCircle2 size={12} />
                  Disetujui Super Admin
                </span>
                <div className="text-xl font-black text-emerald-300 font-display mt-1">
                  {pettyCashList.filter(r => r.status === 'approved').length}
                </div>
              </div>

              <div className="bg-slate-900 border border-teal-900/40 rounded-2xl p-4">
                <span className="text-[10px] font-bold text-teal-400 uppercase tracking-wider font-mono">Total Dana Disetujui</span>
                <div className="text-xl font-black text-teal-300 font-display mt-1">
                  {formatRupiah(pettyCashList.filter(r => r.status === 'approved').reduce((acc, c) => acc + (c.amount || 0), 0))}
                </div>
              </div>
            </div>

            {/* Requests Table */}
            <div className="bg-slate-900 border border-slate-800 rounded-3xl overflow-hidden shadow-xl">
              <div className="p-4 sm:p-5 border-b border-slate-800 flex items-center justify-between">
                <h3 className="text-sm font-bold text-white font-display">Daftar Pengajuan Kas Kecil Staf</h3>
                <span className="text-xs text-slate-400">Sinkronisasi Real-time dengan Supabase</span>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-950/60 text-slate-400 font-mono text-[11px] uppercase border-b border-slate-800">
                    <tr>
                      <th className="py-3 px-4 font-bold">ID / Tanggal</th>
                      <th className="py-3 px-4 font-bold">Pemohon</th>
                      <th className="py-3 px-4 font-bold">Keperluan Pengeluaran</th>
                      <th className="py-3 px-4 font-bold text-right">Nominal (Rp)</th>
                      <th className="py-3 px-4 font-bold text-center">Status Super Admin</th>
                      <th className="py-3 px-4 font-bold text-right">Aksi</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60 font-medium">
                    {pettyCashList.map(req => {
                      const isPending = req.status === 'pending';
                      const isApproved = req.status === 'approved';
                      const isRejected = req.status === 'rejected';

                      return (
                        <tr key={req.id} className="hover:bg-slate-850/50 transition-colors">
                          <td className="py-3.5 px-4 font-mono text-slate-400">
                            <span className="font-bold text-white">#{req.id}</span>
                            <span className="block text-[10px] text-slate-500">{req.date}</span>
                          </td>
                          <td className="py-3.5 px-4 font-bold text-slate-200">
                            {req.applicant}
                          </td>
                          <td className="py-3.5 px-4 text-slate-300">
                            {req.purpose}
                          </td>
                          <td className="py-3.5 px-4 text-right font-mono font-bold text-emerald-400">
                            {formatRupiah(req.amount)}
                          </td>
                          <td className="py-3.5 px-4 text-center">
                            {isPending && (
                              <span className="px-2.5 py-1 rounded-full text-[10px] font-bold bg-amber-500/10 text-amber-300 border border-amber-500/30 inline-flex items-center gap-1.5">
                                <Clock size={11} />
                                Menunggu Persetujuan
                              </span>
                            )}
                            {isApproved && (
                              <span className="px-2.5 py-1 rounded-full text-[10px] font-bold bg-emerald-500/10 text-emerald-300 border border-emerald-500/30 inline-flex items-center gap-1.5">
                                <CheckCircle2 size={11} />
                                Disetujui (Dana Siap)
                              </span>
                            )}
                            {isRejected && (
                              <span className="px-2.5 py-1 rounded-full text-[10px] font-bold bg-rose-500/10 text-rose-300 border border-rose-500/30 inline-flex items-center gap-1.5">
                                <X size={11} />
                                Ditolak
                              </span>
                            )}
                          </td>
                          <td className="py-3.5 px-4 text-right">
                            <div className="flex items-center justify-end gap-1.5">
                              <button
                                onClick={() => {
                                  setEditingPettyCashId(req.id);
                                  setPettyCashForm({
                                    amount: String(req.amount || ''),
                                    purpose: req.purpose || '',
                                    date: req.date || todayJakarta()
                                  });
                                  setShowPettyCashModal(true);
                                }}
                                className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white border border-slate-700 transition-colors cursor-pointer"
                                title="Edit pengajuan kas kecil"
                              >
                                <Edit size={12} />
                              </button>
                              <button
                                onClick={() => handleDeletePettyCash(req)}
                                className="p-1.5 rounded-lg bg-slate-800 hover:bg-rose-900/40 text-slate-400 hover:text-rose-400 border border-slate-700 transition-colors cursor-pointer"
                                title="Hapus pengajuan kas kecil"
                              >
                                <Trash2 size={12} />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}

                    {pettyCashList.length === 0 && (
                      <tr>
                        <td colSpan={6} className="py-8 text-center text-slate-500">
                          Belum ada pengajuan kas kecil saat ini. Klik "Buat Pengajuan Kas Kecil" untuk menambahkan.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

      </main>

      {/* ========================================================================= */}
      {/* MODAL: CHANGE ROOM STATUS                                                 */}
      {/* ========================================================================= */}
      {selectedRoomForStatus && (
        <div className="fixed inset-0 bg-black/80 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-800 rounded-3xl p-6 w-full max-w-sm space-y-4 shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-white font-display">
                Ubah Status Kamar {selectedRoomForStatus.room_number}
              </h3>
              <button 
                onClick={() => setSelectedRoomForStatus(null)}
                className="p-1 rounded-lg text-slate-400 hover:text-white"
              >
                <X size={16} />
              </button>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-bold text-slate-400 font-mono uppercase tracking-wider block">
                Kategori Kelas Kamar:
              </label>
              <select
                value={newRoomType}
                onChange={(e) => setNewRoomType(e.target.value as Room['room_type'])}
                className="w-full bg-slate-950 border border-slate-800 rounded-xl p-2.5 text-xs font-bold text-white outline-none focus:border-teal-500 cursor-pointer"
              >
                <option value="Standard">Standard</option>
                <option value="Deluxe">Deluxe</option>
                <option value="Premium">Premium</option>
                <option value="Premium Plus">Premium Plus</option>
              </select>
            </div>

            <div className="space-y-2">
              <label className="text-xs font-bold text-slate-400 font-mono uppercase tracking-wider">
                Pilih Status Operasional:
              </label>
              {[
                { id: 'available', label: 'Siap Huni (Available)', desc: 'Kamar bersih dan siap ditempati penyewa baru' },
                { id: 'occupied', label: 'Terisi (Occupied)', desc: 'Kamar sedang disewa oleh penghuni kos' },
                { id: 'cleaning', label: 'Pembersihan (Cleaning)', desc: 'Kamar kotor dan perlu dibersihkan housekeeping' },
                { id: 'maintenance', label: 'Perbaikan (Maintenance)', desc: 'Fasilitas kamar sedang rusak/diperbaiki teknisi' }
              ].map(opt => (
                <label 
                  key={opt.id}
                  onClick={() => setNewRoomStatus(opt.id)}
                  className={`flex items-start gap-3 p-3 rounded-xl border cursor-pointer transition-all ${
                    newRoomStatus === opt.id 
                      ? 'bg-teal-500/10 border-teal-500/40 text-white' 
                      : 'bg-slate-950 border-slate-800 text-slate-300 hover:bg-slate-850'
                  }`}
                >
                  <input 
                    type="radio" 
                    name="roomStatus" 
                    checked={newRoomStatus === opt.id} 
                    onChange={() => {}}
                    className="mt-0.5 text-teal-500" 
                  />
                  <div>
                    <div className="text-xs font-bold">{opt.label}</div>
                    <div className="text-[11px] text-slate-400">{opt.desc}</div>
                  </div>
                </label>
              ))}
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                onClick={() => setSelectedRoomForStatus(null)}
                className="px-4 py-2 rounded-xl text-xs font-bold text-slate-400 hover:text-white"
              >
                Batal
              </button>
              <button
                onClick={handleUpdateRoomStatus}
                className="px-4 py-2 rounded-xl bg-teal-600 hover:bg-teal-500 text-white text-xs font-bold shadow-md cursor-pointer"
              >
                Simpan Status
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* MODAL: CREATE MAINTENANCE TICKET                                          */}
      {/* ========================================================================= */}
      {showMaintenanceModal && (
        <div className="fixed inset-0 bg-black/80 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-800 rounded-3xl p-6 w-full max-w-md space-y-4 shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-white font-display flex items-center gap-2">
                <Wrench size={16} className="text-teal-400" />
                <span>Buat Tiket Kerusakan Fasilitas</span>
              </h3>
              <button 
                onClick={() => setShowMaintenanceModal(false)}
                className="p-1 rounded-lg text-slate-400 hover:text-white"
              >
                <X size={16} />
              </button>
            </div>

            <form onSubmit={handleCreateMaintenanceTicket} className="space-y-3 text-xs">
              <div>
                <label className="block text-[11px] font-bold text-slate-400 uppercase tracking-wider font-mono mb-1">
                  Gedung Kos
                </label>
                <select
                  value={maintenanceForm.property_id}
                  onChange={(e) => setMaintenanceForm({ ...maintenanceForm, property_id: Number(e.target.value) })}
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl p-2.5 text-white outline-none focus:border-teal-500"
                >
                  {properties.map(p => (
                    <option key={p.id} value={p.id}>{p.name}</option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[11px] font-bold text-slate-400 uppercase tracking-wider font-mono mb-1">
                    Nomor Kamar
                  </label>
                  <input
                    type="text"
                    required
                    placeholder="contoh: 101"
                    value={maintenanceForm.room}
                    onChange={(e) => setMaintenanceForm({ ...maintenanceForm, room: e.target.value })}
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl p-2.5 text-white outline-none focus:border-teal-500"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-400 uppercase tracking-wider font-mono mb-1">
                    Prioritas
                  </label>
                  <select
                    value={maintenanceForm.priority}
                    onChange={(e) => setMaintenanceForm({ ...maintenanceForm, priority: e.target.value as any })}
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl p-2.5 text-white outline-none focus:border-teal-500"
                  >
                    <option value="Normal">Normal</option>
                    <option value="High">Tinggi (High)</option>
                    <option value="Critical">Mendesak (Critical)</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-400 uppercase tracking-wider font-mono mb-1">
                  Judul Keluhan / Masalah
                </label>
                <input
                  type="text"
                  required
                  placeholder="contoh: AC Tidak Dingin / Kran Air Patah"
                  value={maintenanceForm.title}
                  onChange={(e) => setMaintenanceForm({ ...maintenanceForm, title: e.target.value })}
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl p-2.5 text-white outline-none focus:border-teal-500"
                />
              </div>

              {/* Nama Teknisi & Siapa yang Melaporkan */}
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[11px] font-bold text-slate-400 uppercase tracking-wider font-mono mb-1">
                    Nama Teknisi
                  </label>
                  <input
                    type="text"
                    required
                    placeholder="contoh: Pak Bambang (AC) / Teknisi In-House"
                    value={maintenanceForm.tech}
                    onChange={(e) => setMaintenanceForm({ ...maintenanceForm, tech: e.target.value })}
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl p-2.5 text-white outline-none focus:border-teal-500"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-400 uppercase tracking-wider font-mono mb-1">
                    Siapa yang Melaporkan
                  </label>
                  <input
                    type="text"
                    required
                    placeholder="contoh: Penghuni Kmr 101 / Staf Shift Pagi"
                    value={maintenanceForm.reported_by}
                    onChange={(e) => setMaintenanceForm({ ...maintenanceForm, reported_by: e.target.value })}
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl p-2.5 text-white outline-none focus:border-teal-500"
                  />
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-400 uppercase tracking-wider font-mono mb-1">
                  Keterangan Tambahan
                </label>
                <textarea
                  rows={3}
                  placeholder="Rincian kerusakan atau instruksi untuk teknisi..."
                  value={maintenanceForm.desc_field}
                  onChange={(e) => setMaintenanceForm({ ...maintenanceForm, desc_field: e.target.value })}
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl p-2.5 text-white outline-none focus:border-teal-500 resize-none"
                />
              </div>

              {/* Biaya Perbaikan (Opsional) & Sinkron Laporan Keuangan */}
              <div className="bg-slate-950 border border-slate-800 rounded-2xl p-3.5 space-y-3">
                <div className="flex items-center justify-between">
                  <label className="text-[11px] font-bold text-teal-300 uppercase tracking-wider font-mono flex items-center gap-1.5">
                    <DollarSign size={13} className="text-teal-400" />
                    <span>Biaya Perbaikan / Sparepart (Opsional)</span>
                  </label>
                  <span className="text-[10px] text-slate-400">Kosongkan jika belum diketahui / gratis</span>
                </div>

                <div className="relative">
                  <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-xs font-bold text-slate-400 font-mono">
                    Rp
                  </span>
                  <input
                    type="number"
                    min="0"
                    step="1000"
                    placeholder="0 (Contoh: 150000)"
                    value={maintenanceForm.cost}
                    onChange={(e) => setMaintenanceForm({ ...maintenanceForm, cost: e.target.value })}
                    className="w-full bg-slate-900 border border-slate-800 rounded-xl py-2.5 pl-10 pr-3 text-white text-xs font-mono outline-none focus:border-teal-500"
                  />
                </div>

                {Number(maintenanceForm.cost) > 0 && (
                  <div className="space-y-2.5 pt-2 border-t border-slate-800">
                    <label className="flex items-start gap-2.5 text-xs text-slate-200 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={maintenanceForm.post_to_finance}
                        onChange={(e) => setMaintenanceForm({ ...maintenanceForm, post_to_finance: e.target.checked })}
                        className="mt-0.5 rounded border-slate-700 text-teal-600 focus:ring-teal-500 bg-slate-900"
                      />
                      <span>
                        <strong className="text-teal-300">Otomatis Catat ke Laporan Keuangan</strong>
                        <span className="block text-[11px] text-slate-400 mt-0.5">
                          Masuk sebagai Beban Pemeliharaan & Perbaikan (Akun 5100) di Laporan Laba Rugi & Buku Besar
                        </span>
                      </span>
                    </label>

                    {maintenanceForm.post_to_finance && (
                      <div>
                        <label className="block text-[10px] font-bold text-slate-400 uppercase tracking-wider font-mono mb-1">
                          Sumber Dana Pengeluaran (Kredit)
                        </label>
                        <select
                          value={maintenanceForm.credit_account_id}
                          onChange={(e) => setMaintenanceForm({ ...maintenanceForm, credit_account_id: Number(e.target.value) })}
                          className="w-full bg-slate-900 border border-slate-800 rounded-xl p-2 text-white text-xs outline-none focus:border-teal-500"
                        >
                          <option value={1010}>Kas Operasional Kos (1010)</option>
                          <option value={1020}>Bank Mandiri Utama (1020)</option>
                          <option value={1030}>Kas Kecil / Petty Cash (1030)</option>
                        </select>
                      </div>
                    )}
                  </div>
                )}
              </div>

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowMaintenanceModal(false)}
                  className="px-4 py-2 rounded-xl text-slate-400 hover:text-white font-bold"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-xl bg-teal-600 hover:bg-teal-500 text-white font-bold shadow-md cursor-pointer"
                >
                  Catat Tiket
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* MODAL: INPUT / UPDATE BIAYA PERBAIKAN & LAPORAN KEUANGAN                   */}
      {/* ========================================================================= */}
      {costModalTicket && (
        <div className="fixed inset-0 bg-black/80 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-800 rounded-3xl p-6 w-full max-w-md space-y-4 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <div>
                <h3 className="text-base font-black text-white font-display flex items-center gap-2">
                  <DollarSign size={18} className="text-teal-400" />
                  <span>Biaya Perbaikan & Laporan Keuangan</span>
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  Kamar {costModalTicket.room} — {costModalTicket.title}
                </p>
              </div>
              <button
                onClick={() => setCostModalTicket(null)}
                className="p-1 rounded-lg text-slate-400 hover:text-white cursor-pointer"
              >
                <X size={16} />
              </button>
            </div>

            <form onSubmit={handleSaveTicketCost} className="space-y-4 text-xs">
              <div>
                <label className="block text-[11px] font-bold text-slate-300 uppercase tracking-wider font-mono mb-1">
                  Nominal Biaya Perbaikan (Rp)
                </label>
                <div className="relative">
                  <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-xs font-bold text-slate-400 font-mono">
                    Rp
                  </span>
                  <input
                    type="number"
                    min="0"
                    step="1000"
                    required
                    placeholder="Contoh: 250000"
                    value={ticketCostInput}
                    onChange={(e) => setTicketCostInput(e.target.value)}
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl py-2.5 pl-10 pr-3 text-white text-sm font-mono font-bold outline-none focus:border-teal-500"
                  />
                </div>
                <p className="text-[10px] text-slate-400 mt-1">
                  Isi nominal biaya teknisi / suku cadang yang dikeluarkan untuk unit ini.
                </p>
              </div>

              <div className="bg-slate-950/80 border border-slate-800 rounded-2xl p-3 space-y-2.5">
                <label className="flex items-start gap-2.5 text-xs text-slate-200 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={ticketCostPostToFinance}
                    onChange={(e) => setTicketCostPostToFinance(e.target.checked)}
                    className="mt-0.5 rounded border-slate-700 text-teal-600 focus:ring-teal-500 bg-slate-900"
                  />
                  <span>
                    <strong className="text-teal-300">Otomatis Masuk Laporan Keuangan</strong>
                    <span className="block text-[11px] text-slate-400 mt-0.5">
                      Tercatat langsung di Laporan Laba Rugi, Buku Besar, dan Jurnal Umum (Beban Perbaikan 5100).
                    </span>
                  </span>
                </label>

                {ticketCostPostToFinance && Number(ticketCostInput) > 0 && (
                  <div>
                    <label className="block text-[10px] font-bold text-slate-400 uppercase tracking-wider font-mono mb-1">
                      Akun Sumber Pengeluaran
                    </label>
                    <select
                      value={ticketCostCreditAccount}
                      onChange={(e) => setTicketCostCreditAccount(Number(e.target.value))}
                      className="w-full bg-slate-900 border border-slate-800 rounded-xl p-2 text-white text-xs outline-none focus:border-teal-500"
                    >
                      <option value={1010}>Kas Operasional Kos (1010)</option>
                      <option value={1020}>Bank Mandiri Utama (1020)</option>
                      <option value={1030}>Kas Kecil / Petty Cash (1030)</option>
                    </select>
                  </div>
                )}
              </div>

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setCostModalTicket(null)}
                  className="px-4 py-2 rounded-xl text-slate-400 hover:text-white font-bold"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={isSubmittingCost}
                  className="px-4 py-2 rounded-xl bg-teal-600 hover:bg-teal-500 text-white font-bold shadow-md cursor-pointer disabled:opacity-50"
                >
                  {isSubmittingCost ? 'Menyimpan...' : 'Simpan & Sinkron Keuangan'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* MODAL: CONTRACT EXTENSION FORM                                            */}
      {/* ========================================================================= */}
      {showExtensionModal && selectedTenantForExtension && (
        <div className="fixed inset-0 bg-black/80 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-800 rounded-3xl p-6 w-full max-w-md space-y-4 shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-white font-display">
                Perpanjang Kontrak Kamar {selectedTenantForExtension.room_number}
              </h3>
              <button 
                onClick={() => setShowExtensionModal(false)}
                className="p-1 rounded-lg text-slate-400 hover:text-white"
              >
                <X size={16} />
              </button>
            </div>

            <div className="bg-slate-950 p-3 rounded-xl border border-slate-850 text-xs space-y-1">
              <div className="text-slate-400">Penghuni: <strong className="text-white">{selectedTenantForExtension.full_name}</strong></div>
              <div className="text-slate-400">Masa Sewa Saat Ini: <strong className="text-teal-400">{selectedTenantForExtension.duration_months} Bulan</strong></div>
            </div>

            <form onSubmit={handleSubmitExtension} className="space-y-3 text-xs">
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[11px] font-bold text-slate-400 uppercase tracking-wider font-mono mb-1">
                    Durasi Perpanjangan
                  </label>
                  <select
                    value={extensionMonths}
                    onChange={(e) => setExtensionMonths(Number(e.target.value))}
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl p-2.5 text-white outline-none focus:border-teal-500"
                  >
                    <option value={1}>1 Bulan</option>
                    <option value={3}>3 Bulan</option>
                    <option value={6}>6 Bulan</option>
                    <option value={12}>12 Bulan (1 Tahun)</option>
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-400 uppercase tracking-wider font-mono mb-1">
                    Tarif Bulanan (Rp)
                  </label>
                  <input
                    type="number"
                    value={extensionMonthlyRate}
                    onChange={(e) => setExtensionMonthlyRate(Number(e.target.value))}
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl p-2.5 text-white outline-none focus:border-teal-500 font-mono"
                  />
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-400 uppercase tracking-wider font-mono mb-1">
                  Metode Pembayaran
                </label>
                <select
                  value={extensionPaymentMethod}
                  onChange={(e) => setExtensionPaymentMethod(e.target.value as any)}
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl p-2.5 text-white outline-none focus:border-teal-500"
                >
                  <option value="Tunai">Tunai / Diterima Staf di Kasir</option>
                  <option value="Transfer Bank">Transfer Bank Manual</option>
                  <option value="Midtrans SNAP">Midtrans QRIS / Virtual Account</option>
                </select>
              </div>

              <div className="bg-teal-950/40 border border-teal-800/40 p-3 rounded-xl flex items-center justify-between font-mono">
                <span className="text-teal-300 font-bold">Total Pelunasan:</span>
                <span className="text-base font-black text-emerald-300">
                  Rp {(Number(extensionMonthlyRate) * Number(extensionMonths)).toLocaleString('id-ID')}
                </span>
              </div>

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowExtensionModal(false)}
                  className="px-4 py-2 rounded-xl text-slate-400 hover:text-white font-bold"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={isSubmittingExtension}
                  className="px-4 py-2 rounded-xl bg-teal-600 hover:bg-teal-500 text-white font-bold shadow-md cursor-pointer"
                >
                  {isSubmittingExtension ? 'Memproses...' : 'Konfirmasi Pelunasan'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* MODAL: CHECK-IN FORM                                                      */}
      {/* ========================================================================= */}
      {showCheckInModal && selectedRoomForCheckIn && (
        <div className="fixed inset-0 bg-black/80 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-800 rounded-3xl p-6 w-full max-w-md space-y-4 shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-white font-display flex items-center gap-2">
                <DoorOpen size={18} className="text-emerald-400" />
                <span>Form Check-In Kamar {selectedRoomForCheckIn.room_number}</span>
              </h3>
              <button 
                onClick={() => setShowCheckInModal(false)}
                className="p-1 rounded-lg text-slate-400 hover:text-white"
              >
                <X size={16} />
              </button>
            </div>

            <form onSubmit={handleSubmitCheckIn} className="space-y-3 text-xs">
              <div>
                <label className="block text-[11px] font-bold text-slate-400 uppercase tracking-wider font-mono mb-1">
                  Nama Lengkap Penghuni
                </label>
                <input
                  type="text"
                  required
                  placeholder="Nama sesuai KTP"
                  value={checkInForm.full_name}
                  onChange={(e) => setCheckInForm({ ...checkInForm, full_name: e.target.value })}
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl p-2.5 text-white outline-none focus:border-teal-500"
                />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[11px] font-bold text-slate-400 uppercase tracking-wider font-mono mb-1">
                    Nomor WhatsApp / HP
                  </label>
                  <input
                    type="tel"
                    required
                    placeholder="08xxxxxxxxxx"
                    value={checkInForm.phone}
                    onChange={(e) => setCheckInForm({ ...checkInForm, phone: e.target.value })}
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl p-2.5 text-white outline-none focus:border-teal-500 font-mono"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-400 uppercase tracking-wider font-mono mb-1">
                    Durasi Sewa
                  </label>
                  <select
                    value={checkInForm.duration_months}
                    onChange={(e) => setCheckInForm({ ...checkInForm, duration_months: Number(e.target.value) })}
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl p-2.5 text-white outline-none focus:border-teal-500"
                  >
                    <option value={1}>1 Bulan</option>
                    <option value={3}>3 Bulan</option>
                    <option value={6}>6 Bulan</option>
                    <option value={12}>12 Bulan</option>
                  </select>
                </div>
              </div>

              {/* Checklist Serah Terima Kunci */}
              <div className="bg-slate-950 p-3 rounded-xl border border-slate-850 space-y-2">
                <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400 font-mono">
                  Checklist Serah Terima Fisik:
                </div>

                <label className="flex items-center gap-2 cursor-pointer text-slate-300">
                  <input
                    type="checkbox"
                    checked={checkInForm.key_received}
                    onChange={(e) => setCheckInForm({ ...checkInForm, key_received: e.target.checked })}
                    className="w-4 h-4 rounded text-teal-500"
                  />
                  <span>Kunci fisik kamar telah diserahkan</span>
                </label>

                <label className="flex items-center gap-2 cursor-pointer text-slate-300">
                  <input
                    type="checkbox"
                    checked={checkInForm.smartcard_given}
                    onChange={(e) => setCheckInForm({ ...checkInForm, smartcard_given: e.target.checked })}
                    className="w-4 h-4 rounded text-teal-500"
                  />
                  <span>Smart Card / Akses pintu utama diserahkan</span>
                </label>

                <label className="flex items-center gap-2 cursor-pointer text-slate-300">
                  <input
                    type="checkbox"
                    checked={checkInForm.room_inspection_done}
                    onChange={(e) => setCheckInForm({ ...checkInForm, room_inspection_done: e.target.checked })}
                    className="w-4 h-4 rounded text-teal-500"
                  />
                  <span>Inspeksi kondisi kamar bersama penghuni OK</span>
                </label>
              </div>

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowCheckInModal(false)}
                  className="px-4 py-2 rounded-xl text-slate-400 hover:text-white font-bold"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={isCheckingIn}
                  className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold shadow-md cursor-pointer disabled:opacity-50"
                >
                  {isCheckingIn ? 'Memproses...' : 'Selesaikan Check-In'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* MODAL: CHECK-OUT CONFIRMATION                                             */}
      {/* ========================================================================= */}
      {showCheckOutModal && selectedTenantForCheckOut && (
        <div className="fixed inset-0 bg-black/80 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-800 rounded-3xl p-6 w-full max-w-md space-y-4 shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-white font-display flex items-center gap-2">
                <UserX size={18} className="text-rose-400" />
                <span>Konfirmasi Check-Out Penghuni</span>
              </h3>
              <button 
                onClick={() => setShowCheckOutModal(false)}
                className="p-1 rounded-lg text-slate-400 hover:text-white"
              >
                <X size={16} />
              </button>
            </div>

            <div className="bg-slate-950 p-3 rounded-xl border border-slate-850 text-xs space-y-1">
              <div className="text-slate-400">Penghuni: <strong className="text-white">{selectedTenantForCheckOut.full_name}</strong></div>
              <div className="text-slate-400">Unit: <strong className="text-teal-400">Kamar {selectedTenantForCheckOut.room_number}</strong></div>
            </div>

            <div className="space-y-2 text-xs">
              <label className="flex items-center gap-2 cursor-pointer text-slate-300">
                <input
                  type="checkbox"
                  checked={checkOutForm.key_returned}
                  onChange={(e) => setCheckOutForm({ ...checkOutForm, key_returned: e.target.checked })}
                  className="w-4 h-4 rounded text-teal-500"
                />
                <span>Kunci fisik & smart card telah dikembalikan lengkap</span>
              </label>

              <div>
                <label className="block text-[11px] font-bold text-slate-400 uppercase tracking-wider font-mono mb-1">
                  Kondisi Kamar Setelah Pengosongan:
                </label>
                <select
                  value={checkOutForm.room_condition}
                  onChange={(e) => setCheckOutForm({ ...checkOutForm, room_condition: e.target.value })}
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl p-2.5 text-white outline-none focus:border-teal-500"
                >
                  <option value="bersih">Kamar Bersih & Rapi</option>
                  <option value="rusak_ringan">Perlu Pembersihan Housekeeping</option>
                  <option value="perlu_perbaikan">Ada Kerusakan Perlu Maintenance</option>
                </select>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowCheckOutModal(false)}
                className="px-4 py-2 rounded-xl text-slate-400 hover:text-white font-bold"
              >
                Batal
              </button>
              <button
                onClick={handleSubmitCheckOut}
                className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-bold shadow-md cursor-pointer"
              >
                Konfirmasi Check-Out
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* MODAL: PETTY CASH REQUEST                                                 */}
      {/* ========================================================================= */}
      {showPettyCashModal && (
        <div className="fixed inset-0 bg-black/80 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-800 rounded-3xl p-6 w-full max-w-md space-y-4 shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-white font-display flex items-center gap-2">
                <Wallet size={18} className="text-emerald-400" />
                <span>Pengajuan Kas Kecil Staf</span>
              </h3>
              <button 
                onClick={() => setShowPettyCashModal(false)}
                className="p-1 rounded-lg text-slate-400 hover:text-white"
              >
                <X size={16} />
              </button>
            </div>

            <p className="text-xs text-slate-400">
              Formulir pengajuan dana belanja operasional mendesak. Data ini akan diteruskan ke <strong>Super Admin</strong> untuk persetujuan.
            </p>

            <form onSubmit={handleSubmitPettyCash} className="space-y-3 text-xs">
              <div>
                <label className="block text-[11px] font-bold text-slate-400 uppercase tracking-wider font-mono mb-1">
                  Nominal Pengajuan (Rp):
                </label>
                <input
                  type="number"
                  required
                  min={1000}
                  step={1000}
                  value={pettyCashForm.amount}
                  onChange={(e) => setPettyCashForm({ ...pettyCashForm, amount: e.target.value })}
                  placeholder="Contoh: 150000"
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl p-2.5 text-emerald-300 font-mono font-bold outline-none focus:border-emerald-500"
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-400 uppercase tracking-wider font-mono mb-1">
                  Rincian Keperluan Belanja:
                </label>
                <textarea
                  required
                  rows={3}
                  value={pettyCashForm.purpose}
                  onChange={(e) => setPettyCashForm({ ...pettyCashForm, purpose: e.target.value })}
                  placeholder="Contoh: Beli 4 pcs lampu bohlam LED untuk koridor lantai 2 & sabun pel lantai"
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl p-2.5 text-white outline-none focus:border-emerald-500 font-medium"
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-400 uppercase tracking-wider font-mono mb-1">
                  Tanggal Pengajuan:
                </label>
                <input
                  type="date"
                  value={pettyCashForm.date}
                  onChange={(e) => setPettyCashForm({ ...pettyCashForm, date: e.target.value })}
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl p-2.5 text-white outline-none focus:border-emerald-500"
                />
              </div>

              <div className="bg-emerald-950/30 border border-emerald-800/40 p-3 rounded-xl flex items-center gap-2 text-emerald-300 text-[11px]">
                <CheckCircle2 size={15} className="shrink-0" />
                <span>Pengajuan ini langsung terhubung secara realtime ke portal Super Admin.</span>
              </div>

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowPettyCashModal(false)}
                  className="px-4 py-2 rounded-xl text-slate-400 hover:text-white font-bold"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={isSubmittingPetty}
                  className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold shadow-md cursor-pointer flex items-center gap-1.5"
                >
                  {isSubmittingPetty ? 'Mengirim...' : 'Kirim ke Super Admin'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* MODAL: URGENT MEMO TO SUPER ADMIN & OWNER                                 */}
      {/* ========================================================================= */}
      {showUrgentMemoModal && (
        <div className="fixed inset-0 bg-black/80 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-rose-900/50 rounded-3xl p-6 w-full max-w-md space-y-4 shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-white font-display flex items-center gap-2">
                <Megaphone size={18} className="text-rose-400" />
                <span>Siarkan Memo Darurat / Peringatan Staf</span>
              </h3>
              <button 
                onClick={() => setShowUrgentMemoModal(false)}
                className="p-1 rounded-lg text-slate-400 hover:text-white"
              >
                <X size={16} />
              </button>
            </div>

            <p className="text-xs text-slate-400">
              Memo darurat ini akan langsung muncul di log aktivitas dan notifikasi <strong>Super Admin</strong> serta <strong>Owner</strong> secara instan.
            </p>

            <form onSubmit={handleSendUrgentMemo} className="space-y-3 text-xs">
              <div>
                <label className="block text-[11px] font-bold text-slate-400 uppercase tracking-wider font-mono mb-1">
                  Tingkat Urgensi:
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setUrgentMemoForm({ ...urgentMemoForm, severity: 'high' })}
                    className={`py-2 px-3 rounded-xl font-bold border transition-all text-center cursor-pointer ${
                      urgentMemoForm.severity === 'high'
                        ? 'bg-amber-500/20 text-amber-300 border-amber-500/50'
                        : 'bg-slate-950 text-slate-400 border-slate-800 hover:border-slate-700'
                    }`}
                  >
                    ⚠️ Prioritas Tinggi
                  </button>
                  <button
                    type="button"
                    onClick={() => setUrgentMemoForm({ ...urgentMemoForm, severity: 'critical' })}
                    className={`py-2 px-3 rounded-xl font-bold border transition-all text-center cursor-pointer ${
                      urgentMemoForm.severity === 'critical'
                        ? 'bg-rose-500/20 text-rose-300 border-rose-500/50'
                        : 'bg-slate-950 text-slate-400 border-slate-800 hover:border-slate-700'
                    }`}
                  >
                    🚨 Sangat Kritis
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-400 uppercase tracking-wider font-mono mb-1">
                  Judul Ringkas Memo:
                </label>
                <input
                  type="text"
                  required
                  value={urgentMemoForm.title}
                  onChange={(e) => setUrgentMemoForm({ ...urgentMemoForm, title: e.target.value })}
                  placeholder="Contoh: Pompa Air Utama Mati / Token Listrik Habis"
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl p-2.5 text-white outline-none focus:border-rose-500 font-medium"
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-400 uppercase tracking-wider font-mono mb-1">
                  Keterangan Lengkap:
                </label>
                <textarea
                  required
                  rows={3}
                  value={urgentMemoForm.detail}
                  onChange={(e) => setUrgentMemoForm({ ...urgentMemoForm, detail: e.target.value })}
                  placeholder="Tuliskan detail kejadian, dampak bagi penghuni, dan tindakan sementara yang sudah diambil..."
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl p-2.5 text-white outline-none focus:border-rose-500 font-medium"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowUrgentMemoModal(false)}
                  className="px-4 py-2 rounded-xl text-slate-400 hover:text-white font-bold"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={isSendingMemo}
                  className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-bold shadow-md cursor-pointer flex items-center gap-1.5"
                >
                  <Send size={13} />
                  <span>{isSendingMemo ? 'Menyiarkan...' : 'Siarkan Sekarang'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* MODAL: SURVEY CREATE / EDIT                                               */}
      {/* ========================================================================= */}
      {showSurveyModal && (
        <div className="fixed inset-0 bg-black/80 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-800 rounded-3xl p-6 w-full max-w-md space-y-4 shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-white font-display flex items-center gap-2">
                <Calendar size={18} className="text-teal-400" />
                <span>{editingSurveyId ? 'Edit Jadwal Survey' : 'Jadwalkan Survey Baru'}</span>
              </h3>
              <button
                onClick={() => setShowSurveyModal(false)}
                className="p-1 rounded-lg text-slate-400 hover:text-white cursor-pointer"
              >
                <X size={16} />
              </button>
            </div>

            <form onSubmit={handleSaveSurvey} className="space-y-3 text-xs">
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[11px] font-bold text-slate-400 uppercase tracking-wider font-mono mb-1">
                    Nama Calon Penyewa
                  </label>
                  <input
                    type="text"
                    required
                    value={surveyForm.tenant_name}
                    onChange={(e) => setSurveyForm({ ...surveyForm, tenant_name: e.target.value })}
                    placeholder="Nama lengkap"
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl p-2.5 text-white outline-none focus:border-teal-500"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-400 uppercase tracking-wider font-mono mb-1">
                    No. WhatsApp
                  </label>
                  <input
                    type="tel"
                    required
                    value={surveyForm.phone}
                    onChange={(e) => setSurveyForm({ ...surveyForm, phone: e.target.value })}
                    placeholder="08xxxxxxxxxx"
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl p-2.5 text-white outline-none focus:border-teal-500 font-mono"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[11px] font-bold text-slate-400 uppercase tracking-wider font-mono mb-1">
                    Gedung Kos
                  </label>
                  <select
                    value={surveyForm.property_id}
                    onChange={(e) => setSurveyForm({ ...surveyForm, property_id: Number(e.target.value) })}
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl p-2.5 text-white outline-none focus:border-teal-500"
                  >
                    {properties.map(p => (
                      <option key={p.id} value={p.id}>{p.name}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-400 uppercase tracking-wider font-mono mb-1">
                    Nomor Kamar Pilihan
                  </label>
                  <input
                    type="text"
                    required
                    value={surveyForm.room_number}
                    onChange={(e) => setSurveyForm({ ...surveyForm, room_number: e.target.value })}
                    placeholder="contoh: 101"
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl p-2.5 text-white outline-none focus:border-teal-500"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[11px] font-bold text-slate-400 uppercase tracking-wider font-mono mb-1">
                    Tanggal Survey
                  </label>
                  <input
                    type="date"
                    value={surveyForm.survey_date}
                    onChange={(e) => setSurveyForm({ ...surveyForm, survey_date: e.target.value })}
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl p-2.5 text-white outline-none focus:border-teal-500"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-400 uppercase tracking-wider font-mono mb-1">
                    Jam Kunjungan
                  </label>
                  <input
                    type="text"
                    value={surveyForm.survey_time_slot}
                    onChange={(e) => setSurveyForm({ ...surveyForm, survey_time_slot: e.target.value })}
                    placeholder="10:00 - 12:00 WIB"
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl p-2.5 text-white outline-none focus:border-teal-500"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[11px] font-bold text-slate-400 uppercase tracking-wider font-mono mb-1">
                    DP Survey (Rp)
                  </label>
                  <input
                    type="number"
                    min={0}
                    step={50000}
                    value={surveyForm.dp_amount}
                    onChange={(e) => setSurveyForm({ ...surveyForm, dp_amount: e.target.value })}
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl p-2.5 text-white outline-none focus:border-teal-500 font-mono"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-400 uppercase tracking-wider font-mono mb-1">
                    Status Survey
                  </label>
                  <select
                    value={surveyForm.status}
                    onChange={(e) => setSurveyForm({ ...surveyForm, status: e.target.value as any })}
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl p-2.5 text-white outline-none focus:border-teal-500"
                  >
                    <option value="pending_payment">Menunggu DP</option>
                    <option value="survey_confirmed">Terkonfirmasi</option>
                    <option value="survey_completed">Selesai Survey</option>
                    <option value="cancelled">Dibatalkan</option>
                  </select>
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowSurveyModal(false)}
                  className="px-4 py-2 rounded-xl text-slate-400 hover:text-white font-bold"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-xl bg-teal-600 hover:bg-teal-500 text-white font-bold shadow-md cursor-pointer"
                >
                  Simpan Survey
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* MODAL: TENANT CREATE / EDIT                                               */}
      {/* ========================================================================= */}
      {showTenantModal && (
        <div className="fixed inset-0 bg-black/80 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-800 rounded-3xl p-6 w-full max-w-md space-y-4 shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-white font-display flex items-center gap-2">
                <UserCheck size={18} className="text-teal-400" />
                <span>{editingTenantId ? 'Edit Data Penghuni' : 'Tambah Penghuni Baru'}</span>
              </h3>
              <button
                onClick={() => setShowTenantModal(false)}
                className="p-1 rounded-lg text-slate-400 hover:text-white cursor-pointer"
              >
                <X size={16} />
              </button>
            </div>

            <form onSubmit={handleSaveTenant} className="space-y-3 text-xs">
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[11px] font-bold text-slate-400 uppercase tracking-wider font-mono mb-1">
                    Nama Lengkap
                  </label>
                  <input
                    type="text"
                    required
                    value={tenantForm.full_name}
                    onChange={(e) => setTenantForm({ ...tenantForm, full_name: e.target.value })}
                    placeholder="Nama sesuai KTP"
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl p-2.5 text-white outline-none focus:border-teal-500"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-400 uppercase tracking-wider font-mono mb-1">
                    No. WhatsApp
                  </label>
                  <input
                    type="tel"
                    required
                    value={tenantForm.phone}
                    onChange={(e) => setTenantForm({ ...tenantForm, phone: e.target.value })}
                    placeholder="08xxxxxxxxxx"
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl p-2.5 text-white outline-none focus:border-teal-500 font-mono"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[11px] font-bold text-slate-400 uppercase tracking-wider font-mono mb-1">
                    Gedung Kos
                  </label>
                  <select
                    value={tenantForm.property_id}
                    onChange={(e) => setTenantForm({ ...tenantForm, property_id: Number(e.target.value) })}
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl p-2.5 text-white outline-none focus:border-teal-500"
                  >
                    {properties.map(p => (
                      <option key={p.id} value={p.id}>{p.name}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-400 uppercase tracking-wider font-mono mb-1">
                    Nomor Kamar
                  </label>
                  <input
                    type="text"
                    required
                    value={tenantForm.room_number}
                    onChange={(e) => setTenantForm({ ...tenantForm, room_number: e.target.value })}
                    placeholder="contoh: 101"
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl p-2.5 text-white outline-none focus:border-teal-500"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[11px] font-bold text-slate-400 uppercase tracking-wider font-mono mb-1">
                    Tanggal Mulai Sewa
                  </label>
                  <input
                    type="date"
                    value={tenantForm.start_date}
                    onChange={(e) => setTenantForm({ ...tenantForm, start_date: e.target.value })}
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl p-2.5 text-white outline-none focus:border-teal-500"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-400 uppercase tracking-wider font-mono mb-1">
                    Durasi Sewa (Bulan)
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={24}
                    value={tenantForm.duration_months}
                    onChange={(e) => setTenantForm({ ...tenantForm, duration_months: Number(e.target.value) })}
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl p-2.5 text-white outline-none focus:border-teal-500 font-mono"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[11px] font-bold text-slate-400 uppercase tracking-wider font-mono mb-1">
                    Status Pembayaran
                  </label>
                  <select
                    value={tenantForm.payment_status}
                    onChange={(e) => setTenantForm({ ...tenantForm, payment_status: e.target.value as any })}
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl p-2.5 text-white outline-none focus:border-teal-500"
                  >
                    <option value="paid">Lunas (Paid)</option>
                    <option value="pending">Tertunda (Pending)</option>
                    <option value="overdue">Tunggakan (Overdue)</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-400 uppercase tracking-wider font-mono mb-1">
                    Status Hunian
                  </label>
                  <select
                    value={tenantForm.status}
                    onChange={(e) => setTenantForm({ ...tenantForm, status: e.target.value as any })}
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl p-2.5 text-white outline-none focus:border-teal-500"
                  >
                    <option value="active">Aktif</option>
                    <option value="checkout">Sudah Check-Out</option>
                  </select>
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowTenantModal(false)}
                  className="px-4 py-2 rounded-xl text-slate-400 hover:text-white font-bold"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-xl bg-teal-600 hover:bg-teal-500 text-white font-bold shadow-md cursor-pointer"
                >
                  Simpan Penghuni
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

    </div>
  );
}
