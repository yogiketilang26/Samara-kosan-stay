import React from 'react';
import { Layers, Plus, ShieldAlert, ShoppingBag, Trash2 } from 'lucide-react';
import { Budget, InventoryItem, PurchaseOrder, Vendor } from '../../types';
import { database } from '../../lib/supabase';
import { todayJakarta } from '../../lib/dateUtils';
import { formatRupiah } from '../../utils/formatCurrency';
import { confirmAction, promptAction } from '../../context/NotificationContext';

export interface ExpenseFormState {
  category: string;
  debitAccount: number;
  creditAccount: number;
  amount: number;
  description: string;
  vendor: string;
  approvalRequired: boolean;
  approvalStatus: string;
}

interface ProcurementInventoryPanelProps {
  expenseForm: ExpenseFormState;
  setExpenseForm: React.Dispatch<React.SetStateAction<ExpenseFormState>>;
  vendors: Vendor[];
  setVendors: React.Dispatch<React.SetStateAction<Vendor[]>>;
  purchaseOrders: PurchaseOrder[];
  setPurchaseOrders: React.Dispatch<React.SetStateAction<PurchaseOrder[]>>;
  inventoryItems: InventoryItem[];
  setInventoryItems: React.Dispatch<React.SetStateAction<InventoryItem[]>>;
  budgets: Budget[];
  setBudgets: React.Dispatch<React.SetStateAction<Budget[]>>;
  userName?: string;
}

export const ProcurementInventoryPanel: React.FC<ProcurementInventoryPanelProps> = ({
  expenseForm,
  setExpenseForm,
  vendors,
  setVendors,
  purchaseOrders,
  setPurchaseOrders,
  inventoryItems,
  setInventoryItems,
  budgets,
  setBudgets,
  userName = 'Admin'
}) => {
  return (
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
                onChange={(e) => setExpenseForm({ ...expenseForm, category: e.target.value })}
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
                onChange={(e) => setExpenseForm({ ...expenseForm, vendor: e.target.value })}
                className="w-full text-xs p-2.5 rounded-xl border border-gray-200 font-semibold bg-white text-slate-900 outline-none focus:border-amber-500 focus:ring-1 focus:ring-amber-500 transition-all"
              >
                <option value="">-- Pilih Supplier --</option>
                {vendors.map((v) => (
                  <option key={v.id} value={v.name}>
                    {v.name} ({v.category})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="text-[10px] text-[#64748B] font-bold block mb-1 uppercase font-mono">Nominal Belanja (Rp)</label>
              <input
                type="number"
                placeholder="Nominal belanja..."
                value={expenseForm.amount || ''}
                onChange={(e) => setExpenseForm({ ...expenseForm, amount: Number(e.target.value) })}
                className="w-full p-2 rounded-xl border border-gray-200 outline-none font-medium font-mono"
              />
            </div>
            <div>
              <label className="text-[10px] text-[#64748B] font-bold block mb-1 uppercase font-mono">Deskripsi Barang / Jasa</label>
              <input
                type="text"
                placeholder="Pembelian sabun cair, lampu led, AC, dll..."
                value={expenseForm.description}
                onChange={(e) => setExpenseForm({ ...expenseForm, description: e.target.value })}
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
                onChange={(e) => setExpenseForm({ ...expenseForm, approvalRequired: e.target.checked })}
                className="w-4 h-4 text-emerald-600 border-gray-300 rounded cursor-pointer"
              />
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button
              onClick={async () => {
                if (expenseForm.amount <= 0 || !expenseForm.description.trim()) {
                  alert('Harap lengkapi deskripsi dan nominal belanja.');
                  return;
                }

                if (expenseForm.approvalRequired) {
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
                    database.logActivity(
                      'System Finance',
                      'REQUEST_PO_APPROVAL',
                      `Pengajuan pembelian ${expenseForm.description} sebesar Rp ${expenseForm.amount}`
                    );
                    alert('Pengajuan PO / Belanja berhasil dikirim ke antrean otorisasi Direksi.');
                    setExpenseForm({
                      category: 'Biaya Operasional',
                      debitAccount: 5100,
                      creditAccount: 1010,
                      amount: 0,
                      description: '',
                      vendor: '',
                      approvalRequired: false,
                      approvalStatus: 'pending'
                    });
                  } catch (err: any) {
                    alert('Gagal mengajukan PO: ' + err.message);
                  }
                } else {
                  try {
                    await database.recordFinancialExpense(
                      5100,
                      1010,
                      expenseForm.amount,
                      `${expenseForm.description} - Vendor: ${expenseForm.vendor || 'Umum'}`,
                      expenseForm.category
                    );

                    const targetBudget = budgets.find(
                      (b) => b.category.includes('Lain-lain') || b.category.includes('Operasional')
                    );
                    if (targetBudget) {
                      await database.saveBudget({
                        ...targetBudget,
                        spent: targetBudget.spent + expenseForm.amount
                      });
                    }

                    const updatedBudgets = budgets.map((b) =>
                      b.category.includes('Lain-lain') || b.category.includes('Operasional')
                        ? { ...b, spent: b.spent + expenseForm.amount }
                        : b
                    );
                    setBudgets(updatedBudgets);

                    database.logActivity(
                      'System Finance',
                      'POST_EXPENSE',
                      `Pencatatan beban ${expenseForm.description} Rp ${expenseForm.amount}`
                    );
                    alert('Pengeluaran operasional instan sukses di-posting ke Ledger!');
                    setExpenseForm({
                      category: 'Biaya Operasional',
                      debitAccount: 5100,
                      creditAccount: 1010,
                      amount: 0,
                      description: '',
                      vendor: '',
                      approvalRequired: false,
                      approvalStatus: 'pending'
                    });
                  } catch (err: any) {
                    alert('Gagal mencatat belanja: ' + err.message);
                  }
                }
              }}
              className="bg-slate-900 hover:bg-[#0D9488]/10 text-[#0D9488] text-white text-xs font-bold px-4 py-2.5 rounded-2xl cursor-pointer"
            >
              {expenseForm.approvalRequired ? 'Kirim Form Persetujuan' : 'Post Belanja Langsung'}
            </button>
          </div>
        </div>

        {/* Procurement PO and Multi-level Approvals (Module 4) */}
        <div className="bg-white rounded-3xl p-5 border border-gray-100 shadow-xs space-y-4">
          <div className="flex justify-between items-center">
            <h4 className="text-xs font-bold text-slate-800 font-display">
              Otorisasi Antrean Purchase Orders & Belanja Berjenjang
            </h4>
          </div>
          <div className="space-y-3">
            {purchaseOrders.map((po) => (
              <div
                key={po.id}
                className="p-3.5 bg-slate-50 border border-slate-100 rounded-2xl flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3"
              >
                <div className="space-y-0.5">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-[9px] text-gray-400">PO-#{po.id}</span>
                    <span
                      className={`text-[8px] px-1.5 py-0.5 rounded font-extrabold uppercase font-mono ${
                        po.status === 'completed'
                          ? 'bg-emerald-50 text-brand-green'
                          : po.status === 'approved'
                            ? 'bg-indigo-50 text-indigo-700'
                            : 'bg-amber-50 text-amber-600'
                      }`}
                    >
                      {po.status === 'pending_approval' ? 'Menunggu Persetujuan' : po.status}
                    </span>
                  </div>
                  <p className="text-xs font-bold text-slate-800">{po.items}</p>
                  <div className="text-[10px] text-[#64748B] font-sans">
                    Vendor: {po.vendor} | Tanggal: {po.date}
                  </div>
                </div>
                <div className="flex items-center gap-3 shrink-0 self-stretch sm:self-auto justify-between border-t sm:border-t-0 border-slate-100 pt-2 sm:pt-0">
                  <span className="font-mono text-xs font-bold text-slate-800">{formatRupiah(po.amount)}</span>
                  {po.status === 'pending_approval' && (
                    <button
                      onClick={async () => {
                        try {
                          await database.recordFinancialExpense(
                            5000,
                            1010,
                            po.amount,
                            `[PR PERSIDANGAN OK] PO #${po.id} - ${po.items}`,
                            'Pemeliharaan Gedung'
                          );
                          await database.savePurchaseOrder({ ...po, status: 'approved' });
                          const updatedPos = purchaseOrders.map((p) =>
                            p.id === po.id ? { ...p, status: 'approved' as const } : p
                          );
                          setPurchaseOrders(updatedPos);
                          database.logActivity(
                            'Director',
                            'APPROVE_PO',
                            `Menyetujui PO #${po.id} nominal Rp ${po.amount}`
                          );
                          alert('PO Berhasil Disetujui! Jurnal pengeluaran otomatis di-posting.');
                        } catch (err: any) {
                          alert('Gagal menyetujui PO: ' + err.message);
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
                        setPurchaseOrders((prev) => prev.filter((p) => p.id !== po.id));
                        database.logActivity(userName, 'DELETE_PO', `Menghapus PO #${po.id}`);
                      } catch (err: any) {
                        alert('Gagal menghapus PO: ' + err.message);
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
        {/* FIFO/Average Inventory Stock Card */}
        <div className="bg-white rounded-3xl p-5 border border-gray-100 shadow-xs space-y-4">
          <div className="flex justify-between items-center">
            <h4 className="text-xs font-bold text-slate-800 font-display flex items-center gap-1.5">
              <Layers size={13} className="text-blue-600" />
              Gudang & Inventaris Amenities (FIFO Stock Card)
            </h4>
            <button
              type="button"
              onClick={async () => {
                const name = await promptAction('Nama barang inventaris baru (contoh: Bohlam LED 12W):');
                if (!name || !name.trim()) return;
                const category = (await promptAction('Kategori barang:', 'Listrik & Fasilitas')) || 'Amenities';
                const stock = Number((await promptAction('Stok awal:', '10')) || 10);
                const unit = (await promptAction('Satuan (Pcs / Botol / Set):', 'Pcs')) || 'Pcs';
                try {
                  const saved = await database.saveInventoryItem({
                    name: name.trim(),
                    category: category.trim(),
                    stock: isNaN(stock) ? 10 : stock,
                    minStock: 5,
                    unit: unit.trim()
                  });
                  setInventoryItems((prev) => [saved, ...prev]);
                  database.logActivity(userName, 'CREATE_INVENTORY', `Menambah item inventaris ${name}`);
                } catch (err: any) {
                  alert('Gagal menambah inventaris: ' + err.message);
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
                    <span
                      className={`text-[11px] font-extrabold font-mono ${
                        item.stock <= item.minStock ? 'text-red-500 animate-pulse' : 'text-emerald-500'
                      }`}
                    >
                      {item.stock} {item.unit}
                    </span>
                    {item.stock <= item.minStock && (
                      <span className="text-[8px] bg-red-50 border border-red-100 text-red-500 font-extrabold block uppercase mt-0.5 px-1 rounded font-mono">
                        Stock Tipis!
                      </span>
                    )}
                  </div>
                </div>
                <div className="flex justify-between items-center pt-1 border-t border-slate-200/50">
                  <span className="text-[9px] text-[#64748B] font-sans">
                    Min: {item.minStock} {item.unit}
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      onClick={async () => {
                        const rawAdjustment = await promptAction(
                          `Stock Opname untuk ${item.name}. Masukkan stock real sekarang:`,
                          item.stock.toString()
                        );
                        if (rawAdjustment === null) return;
                        const val = Number(rawAdjustment);
                        if (isNaN(val) || val < 0) {
                          alert('Harap masukkan angka stock valid.');
                          return;
                        }

                        const diff = val - item.stock;
                        if (diff !== 0) {
                          const cost = Math.abs(diff) * 25000;
                          if (diff < 0) {
                            await database.recordFinancialExpense(
                              5100,
                              1010,
                              cost,
                              `[STOK OPNAME SELISIH] Pengurangan stock ${item.name} sebanyak ${Math.abs(diff)} unit`,
                              'Kerugian Selisih Persediaan'
                            );
                          } else {
                            await database.recordFinancialExpense(
                              1010,
                              4300,
                              cost,
                              `[STOK OPNAME SELISIH] Kelebihan penemuan persediaan ${item.name} sebanyak ${diff} unit`,
                              'Pendapatan Operasional Lainnya'
                            );
                          }

                          await database.saveInventoryItem({ ...item, stock: val });
                          database.logActivity(
                            'System Finance',
                            'STOCK_OPNAME',
                            `Stock opname ${item.name} disesuaikan dari ${item.stock} ke ${val}`
                          );
                          alert('Stock Opname tersimpan! Jurnal selisih inventaris ter-posting otomatis.');

                          const updatedItems = inventoryItems.map((i) =>
                            i.id === item.id ? { ...i, stock: val } : i
                          );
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
                          setInventoryItems((prev) => prev.filter((i) => i.id !== item.id));
                        } catch (err: any) {
                          alert('Gagal menghapus item inventaris: ' + err.message);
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
                const name = await promptAction('Nama vendor / rekanan baru:');
                if (!name || !name.trim()) return;
                const category = (await promptAction('Kategori layanan vendor:', 'Maintenance & AC')) || 'Umum';
                const phone = (await promptAction('Nomor telepon / WhatsApp vendor:', '081200000000')) || '-';
                try {
                  const saved = await database.saveVendor({
                    name: name.trim(),
                    category: category.trim(),
                    phone: phone.trim()
                  });
                  setVendors((prev) => [saved, ...prev]);
                  database.logActivity(userName, 'CREATE_VENDOR', `Menambah vendor ${name}`);
                } catch (err: any) {
                  alert('Gagal menambah vendor: ' + err.message);
                }
              }}
              className="bg-slate-900 hover:bg-slate-800 text-white font-bold text-[9px] px-2.5 py-1 rounded-lg flex items-center gap-1 cursor-pointer"
            >
              <Plus size={10} /> Tambah Vendor
            </button>
          </div>
          <div className="space-y-2">
            {vendors.map((v) => (
              <div
                key={v.id}
                className="p-2 px-3 bg-slate-50 border border-slate-100 rounded-xl flex justify-between items-center text-xs"
              >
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
                        setVendors((prev) => prev.filter((item) => item.id !== v.id));
                      } catch (err: any) {
                        alert('Gagal menghapus vendor: ' + err.message);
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
  );
};
