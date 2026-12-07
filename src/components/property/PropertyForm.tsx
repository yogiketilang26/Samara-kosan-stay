import React, { useState, useEffect, useRef } from 'react';
import { Property } from '../../types';
import { compressImage } from '../../utils/imageCompressor';
import { uploadToSupabaseStorage } from '../../utils/storageUploader';
import { Button } from '../common/Button';
import { UploadCloud, Trash2, Image, RotateCw, Loader2, MapPin, Navigation, Search, Link2, CheckCircle2 } from 'lucide-react';
import { database } from '../../lib/supabase';
import * as LucideIcons from 'lucide-react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { createGoogleMapsRoadmapLayer, createOsmStandardTileLayer, GOOGLE_ATTRIBUTION, OSM_ATTRIBUTION } from '../../utils/mapTiles';
import { parseGoogleMapsCoordinates, normalizeCoordinatePair } from '../../utils/mapCoordinates';
import { useAuth } from '../../hooks/useAuth';
import { confirmAction } from '../../context/NotificationContext';

const renderIcon = (iconName: string) => {
  const IconComponent = (LucideIcons as any)[iconName] || LucideIcons.HelpCircle;
  return <IconComponent size={12} className="shrink-0" />;
};

interface PropertyFormProps {
  property?: Property | null;
  onSave: (prop: Partial<Property>) => void;
  onCancel: () => void;
  isSaving?: boolean;
}

export const PropertyForm: React.FC<PropertyFormProps> = ({
  property,
  onSave,
  onCancel,
  isSaving = false
}) => {
  const { user } = useAuth();
  const rawRole = String(user?.raw_role || user?.role || '').trim().toLowerCase();
  const simulatedRole = typeof window !== 'undefined' ? (localStorage.getItem('samara_simulated_role') || '').trim().toLowerCase() : '';
  const canUploadImages = ['admin', 'super', 'super_admin', 'anak_owner', 'anak owner'].includes(rawRole) || simulatedRole === 'anak_owner';

  const [formData, setFormData] = useState({
    name: '',
    address: '',
    price: 1500000,
    deposit_amount: 500000,
    type: 'campur' as 'putra' | 'putri' | 'campur',
    image_url: '',
    images: [] as string[],
    lat: -6.2,
    lng: 106.8,
    description: '',
    additional_rules: '',
    policies: '',
    terms: '',
    regulations: '',
    is_airbnb_enabled: false,
    airbnb_url: ''
  });

  const [masterFacilities, setMasterFacilities] = useState<any[]>([]);
  const [selectedFacilityIds, setSelectedFacilityIds] = useState<number[]>([]);

  useEffect(() => {
    async function loadMasterFacilities() {
      try {
        const facs = await database.fetchMasterFacilities();
        setMasterFacilities(facs);
      } catch (err) {
        console.error('Error loading master facilities in PropertyForm:', err);
      }
    }
    loadMasterFacilities();
  }, []);

  const [gmapsInput, setGmapsInput] = useState('');
  const [gmapsSuccessMsg, setGmapsSuccessMsg] = useState('');

  useEffect(() => {
    if (property) {
      const norm = normalizeCoordinatePair(property.lat, property.lng);
      setFormData({
        name: property.name,
        address: property.address,
        price: property.price,
        deposit_amount: property.deposit_amount ?? 500000,
        type: property.type,
        image_url: property.image_url,
        images: property.images || [],
        lat: norm ? norm.lat : (property.lat ? -Math.abs(property.lat) : -6.195621),
        lng: norm ? norm.lng : (property.lng || 106.848815),
        description: property.description || '',
        additional_rules: property.additional_rules || '',
        policies: property.policies || '',
        terms: property.terms || '',
        regulations: property.regulations || '',
        is_airbnb_enabled: Boolean(property.is_airbnb_enabled || property.airbnb_url),
        airbnb_url: property.airbnb_url || ''
      });
      setSelectedFacilityIds((property.facilities || []).map((f: any) => typeof f === 'number' ? f : (f?.id || f?.facility_id)).filter(Boolean));
    } else {
      setSelectedFacilityIds([]);
    }
  }, [property]);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const galleryInputRef = useRef<HTMLInputElement>(null);

  const [isUploadingMain, setIsUploadingMain] = useState(false);
  const [isUploadingGallery, setIsUploadingGallery] = useState(false);

  // Map Picker State
  const miniMapContainerRef = useRef<HTMLDivElement>(null);
  const miniMapRef = useRef<L.Map | null>(null);
  const miniMarkerRef = useRef<L.Marker | null>(null);
  const [searchLocationQuery, setSearchLocationQuery] = useState('');
  const [isSearchingLocation, setIsSearchingLocation] = useState(false);

  // Smart Google Maps Link / Coordinates Parser
  const handleGmapsPaste = (val: string) => {
    setGmapsInput(val);
    if (!val || !val.trim()) {
      setGmapsSuccessMsg('');
      return;
    }

    const parsed = parseGoogleMapsCoordinates(val);
    if (parsed) {
      setFormData(prev => ({
        ...prev,
        lat: parsed.lat,
        lng: parsed.lng
      }));
      setGmapsSuccessMsg(`Koordinat Google Maps terdeteksi: ${parsed.lat}, ${parsed.lng}`);
      if (miniMapRef.current) {
        miniMapRef.current.flyTo([parsed.lat, parsed.lng], 17, { duration: 1.0 });
      }
      setTimeout(() => setGmapsSuccessMsg(''), 6000);
    }
  };

  // Initialize / Sync mini map with ResizeObserver
  useEffect(() => {
    if (!miniMapContainerRef.current) return;

    const lat = formData.lat || -6.195621;
    const lng = formData.lng || 106.848815;

    if (!miniMapRef.current) {
      const map = L.map(miniMapContainerRef.current, {
        center: [lat, lng],
        zoom: 16,
        zoomControl: false,
        attributionControl: false
      });

      createGoogleMapsRoadmapLayer().addTo(map);

      map.on('click', (e: L.LeafletMouseEvent) => {
        const norm = normalizeCoordinatePair(e.latlng.lat, e.latlng.lng);
        const newLat = norm ? norm.lat : parseFloat(e.latlng.lat.toFixed(6));
        const newLng = norm ? norm.lng : parseFloat(e.latlng.lng.toFixed(6));
        setFormData(prev => ({ ...prev, lat: newLat, lng: newLng }));
      });

      miniMapRef.current = map;
    }

    // Auto-invalidate map size when modal renders / animates
    const ro = new ResizeObserver(() => {
      miniMapRef.current?.invalidateSize();
    });
    ro.observe(miniMapContainerRef.current);

    const timer1 = setTimeout(() => miniMapRef.current?.invalidateSize(), 150);
    const timer2 = setTimeout(() => miniMapRef.current?.invalidateSize(), 400);

    return () => {
      ro.disconnect();
      clearTimeout(timer1);
      clearTimeout(timer2);
      if (miniMapRef.current) {
        miniMapRef.current.remove();
        miniMapRef.current = null;
      }
    };
  }, []);

  // Update Mini Map Marker when formData.lat/lng changes
  useEffect(() => {
    if (!miniMapRef.current) return;

    const lat = formData.lat || -6.195621;
    const lng = formData.lng || 106.848815;

    if (miniMarkerRef.current) {
      miniMarkerRef.current.remove();
    }

    const propIcon = L.divIcon({
      className: 'custom-property-form-marker',
      html: `
        <div style="display:flex; flex-direction:column; align-items:center; cursor:grab;">
          <div style="background:#2E6F40; color:white; font-size:10px; font-weight:800; padding:3px 6px; border-radius:8px; box-shadow:0 2px 8px rgba(0,0,0,0.3); border:1.5px solid #E4B363; white-space:nowrap;">
            📍 Titik Kos
          </div>
          <div style="width:0; height:0; border-left:5px solid transparent; border-right:5px solid transparent; border-top:7px solid #2E6F40;"></div>
        </div>
      `,
      iconSize: [80, 36],
      iconAnchor: [40, 36]
    });

    const marker = L.marker([lat, lng], {
      icon: propIcon,
      draggable: true
    }).addTo(miniMapRef.current);

    marker.on('dragend', (e: any) => {
      const pos = e.target.getLatLng();
      const newLat = parseFloat(pos.lat.toFixed(6));
      const newLng = parseFloat(pos.lng.toFixed(6));
      setFormData(prev => ({ ...prev, lat: newLat, lng: newLng }));
    });

    miniMarkerRef.current = marker;
    miniMapRef.current.panTo([lat, lng]);
  }, [formData.lat, formData.lng]);

  const handleSearchAddressOnMiniMap = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!searchLocationQuery.trim()) return;

    setIsSearchingLocation(true);
    try {
      const endpoint = `https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(
        searchLocationQuery + ', Indonesia'
      )}&limit=1`;
      const res = await fetch(endpoint, {
        headers: { 'Accept-Language': 'id,en', 'User-Agent': 'SamaraStay-PropertyForm/1.0' }
      });
      const data = await res.json();
      if (data && data.length > 0) {
        const lat = parseFloat(parseFloat(data[0].lat).toFixed(6));
        const lng = parseFloat(parseFloat(data[0].lon).toFixed(6));
        setFormData(prev => ({
          ...prev,
          lat,
          lng,
          address: prev.address || data[0].display_name
        }));
        if (miniMapRef.current) {
          miniMapRef.current.flyTo([lat, lng], 17);
        }
      } else {
        alert('Lokasi tidak ditemukan. Coba ketik nama jalan atau gedung yang lebih spesifik.');
      }
    } catch (err) {
      console.error('Nominatim search error in PropertyForm:', err);
    } finally {
      setIsSearchingLocation(false);
    }
  };

  const handleGetDeviceGPSInForm = () => {
    if (!navigator.geolocation) {
      alert('Browser tidak mendukung geolokasi GPS.');
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const lat = parseFloat(pos.coords.latitude.toFixed(6));
        const lng = parseFloat(pos.coords.longitude.toFixed(6));
        setFormData(prev => ({ ...prev, lat, lng }));
        if (miniMapRef.current) {
          miniMapRef.current.flyTo([lat, lng], 17);
        }
      },
      (err) => {
        alert('Gagal mengambil GPS: ' + err.message);
      },
      { enableHighAccuracy: true }
    );
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!canUploadImages) {
      alert("Hanya Admin, Super Admin, dan Anak Owner yang dapat mengunggah gambar properti.");
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }
    const file = e.target.files?.[0];
    if (file) {
      if (file.size > 20 * 1024 * 1024) {
        alert("Ukuran gambar maksimal adalah 20MB!");
        if (fileInputRef.current) fileInputRef.current.value = '';
        return;
      }
      setIsUploadingMain(true);
      try {
        // Fast local compression for instant UI display
        const compressedBase64 = await compressImage(file, 1280, 960, 0.85);
        setFormData(prev => ({
          ...prev,
          image_url: compressedBase64
        }));

        // Attempt storage upload in background for permanent storage URL
        try {
          const result = await uploadToSupabaseStorage(
            file,
            'property-images',
            `prop_${formData.name || 'main'}`,
            { maxLongestSide: 1920, quality: 0.92 }
          );
          if (result.publicUrl) {
            setFormData(prev => ({
              ...prev,
              image_url: result.publicUrl
            }));
          }
        } catch (storageErr) {
          console.info('[PropertyForm] Storage upload notice, using compressed image Base64 data URL.');
        }
      } catch (err: any) {
        console.error('[PropertyForm] Upload main image error:', err);
        alert("Gagal memproses gambar properti.");
      } finally {
        setIsUploadingMain(false);
        if (fileInputRef.current) {
          fileInputRef.current.value = '';
        }
      }
    }
  };

  const handleRemoveImage = async (e: React.MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();
    if (await confirmAction("Apakah Anda yakin ingin menghapus gambar utama properti ini?")) {
      setFormData(prev => ({
        ...prev,
        image_url: ''
      }));
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  };

  const handleGalleryFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!canUploadImages) {
      alert("Hanya Admin, Super Admin, dan Anak Owner yang dapat mengunggah gambar galeri properti.");
      if (galleryInputRef.current) galleryInputRef.current.value = '';
      return;
    }
    const files = e.target.files;
    if (files && files.length > 0) {
      setIsUploadingGallery(true);
      const newImages = [...formData.images];
      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        if (file.size > 20 * 1024 * 1024) {
          alert("Ukuran gambar maksimal adalah 20MB!");
          continue;
        }
        try {
          const compressedBase64 = await compressImage(file, 1280, 960, 0.85);
          newImages.push(compressedBase64);

          // Attempt storage upload in background
          uploadToSupabaseStorage(
            file,
            'property-images',
            `prop_gal_${formData.name || 'gallery'}`,
            { maxLongestSide: 1920, quality: 0.92 }
          ).then(result => {
            if (result.publicUrl) {
              setFormData(prev => ({
                ...prev,
                images: prev.images.map(img => img === compressedBase64 ? result.publicUrl : img)
              }));
            }
          }).catch(() => {});
        } catch (compressErr) {
          console.error('[PropertyForm] Gallery image compression failed:', compressErr);
        }
      }
      setFormData(prev => ({
        ...prev,
        images: newImages.slice(0, 4) // max 4 images
      }));
      setIsUploadingGallery(false);
      if (galleryInputRef.current) {
        galleryInputRef.current.value = '';
      }
    }
  };

  const handleRemoveGalleryImage = async (index: number) => {
    if (await confirmAction("Apakah Anda yakin ingin menghapus foto galeri ini?")) {
      setFormData(prev => ({
        ...prev,
        images: prev.images.filter((_, idx) => idx !== index)
      }));
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    let finalImageUrl = formData.image_url;
    if (finalImageUrl && finalImageUrl.startsWith('data:')) {
      try {
        const result = await uploadToSupabaseStorage(
          finalImageUrl,
          'property-images',
          `prop_${formData.name || 'main'}`,
          { maxLongestSide: 1920, quality: 0.92 }
        );
        if (result.publicUrl) finalImageUrl = result.publicUrl;
      } catch (e) {
        console.warn('[PropertyForm] Image storage upload before save warning:', e);
      }
    }

    let finalImages = formData.images;
    if (finalImages && finalImages.some(img => img.startsWith('data:'))) {
      finalImages = await Promise.all(
        finalImages.map(async (img, idx) => {
          if (!img.startsWith('data:')) return img;
          try {
            const result = await uploadToSupabaseStorage(
              img,
              'property-images',
              `prop_gal_${formData.name || 'gallery'}_${idx}`,
              { maxLongestSide: 1920, quality: 0.92 }
            );
            return result.publicUrl || img;
          } catch (e) {
            console.warn('[PropertyForm] Gallery image upload before save warning:', e);
            return img;
          }
        })
      );
    }

    const norm = normalizeCoordinatePair(formData.lat, formData.lng);
    const finalLat = norm ? norm.lat : (formData.lat ? -Math.abs(Number(formData.lat)) : -6.195621);
    const finalLng = norm ? norm.lng : Number(formData.lng || 106.848815);

    onSave({
      id: property?.id,
      name: formData.name,
      address: formData.address,
      price: Number(formData.price),
      deposit_amount: Number(formData.deposit_amount),
      type: formData.type,
      facilities: selectedFacilityIds as any,
      image_url: finalImageUrl,
      images: finalImages,
      lat: finalLat,
      lng: finalLng,
      description: formData.description,
      additional_rules: formData.additional_rules,
      policies: formData.policies,
      terms: formData.terms,
      regulations: formData.regulations,
      is_airbnb_enabled: Boolean(formData.is_airbnb_enabled || formData.airbnb_url.trim()),
      airbnb_url: formData.airbnb_url.trim() || null
    });
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-4 font-sans text-xs text-slate-300">
      <div className="space-y-1">
        <label className="text-[10px] uppercase font-bold tracking-wider text-slate-400 font-mono">Nama Kosan Properti</label>
        <input 
          type="text" 
          required
          value={formData.name}
          onChange={(e) => setFormData({ ...formData, name: e.target.value })}
          placeholder="Contoh: Kos Tiara Kemayoran"
          className="w-full bg-slate-950 border border-slate-800 p-2 rounded-xl text-slate-200 outline-none focus:border-amber-500 font-semibold text-[11px]"
        />
        <span className="text-[10px] text-slate-500 block">Penulisan huruf besar dan kecil akan tersimpan dan tampil sesuai yang Anda ketikkan.</span>
      </div>

      <div className="space-y-1">
        <label className="text-[10px] uppercase font-bold tracking-wider text-slate-400 font-mono">Alamat Fisik Lengkap</label>
        <input 
          type="text" 
          required
          value={formData.address}
          onChange={(e) => setFormData({ ...formData, address: e.target.value })}
          placeholder="Jl. Ciputra Raya No. 45, Jakarta Selatan"
          className="w-full bg-slate-950 border border-slate-800 p-2 rounded-xl text-slate-200 outline-none focus:border-amber-500"
        />
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="space-y-1">
          <label className="text-[10px] uppercase font-bold tracking-wider text-slate-400 font-mono">Tarif Mulai (IDR / Bln)</label>
          <input 
            type="number" 
            required
            value={formData.price}
            onChange={(e) => setFormData({ ...formData, price: Number(e.target.value) })}
            className="w-full bg-slate-950 border border-slate-800 p-2 rounded-xl text-slate-200 font-mono text-[11px]"
          />
        </div>

        <div className="space-y-1">
          <label className="text-[10px] uppercase font-bold tracking-wider text-amber-400 font-mono">Deposit Gedung (IDR)</label>
          <input 
            type="number" 
            required
            value={formData.deposit_amount}
            onChange={(e) => setFormData({ ...formData, deposit_amount: Number(e.target.value) })}
            placeholder="500000"
            className="w-full bg-slate-950 border border-amber-500/50 p-2 rounded-xl text-amber-400 font-mono font-bold text-[11px]"
          />
        </div>

        <div className="space-y-1">
          <label className="text-[10px] uppercase font-bold tracking-wider text-slate-400 font-mono">Kategori Penghuni</label>
          <select 
            value={formData.type}
            onChange={(e) => setFormData({ ...formData, type: e.target.value as any })}
            className="w-full bg-slate-950 border border-slate-800 p-2 rounded-xl text-slate-200 outline-none font-bold uppercase cursor-pointer"
          >
            <option value="campur">CAMPUR</option>
            <option value="putra">PUTRA</option>
            <option value="putri">PUTRI</option>
          </select>
        </div>
      </div>

      <div className="space-y-2">
        <label className="text-[10px] uppercase font-bold tracking-wider text-slate-400 font-mono">Fasilitas Properti (Pilih Master Fasilitas)</label>
        {masterFacilities.length > 0 ? (
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 p-3 bg-slate-950/45 rounded-2xl border border-slate-900 max-h-48 overflow-y-auto">
            {masterFacilities.map((fac) => {
              const isSelected = selectedFacilityIds.includes(fac.id);
              return (
                <button
                  key={fac.id}
                  type="button"
                  onClick={() => {
                    if (isSelected) {
                      setSelectedFacilityIds(prev => prev.filter(id => id !== fac.id));
                    } else {
                      setSelectedFacilityIds(prev => [...prev, fac.id]);
                    }
                  }}
                  className={`flex items-center gap-2 p-2 rounded-xl text-[10px] font-semibold border transition-all cursor-pointer text-left ${
                    isSelected
                      ? 'bg-[#0D9488]/20 text-[#0D9488] border-[#0D9488]/50 shadow-sm'
                      : 'bg-slate-900 text-slate-400 border-slate-800 hover:text-slate-300 hover:border-slate-700'
                  }`}
                >
                  <div className="shrink-0">{renderIcon(fac.icon)}</div>
                  <div className="truncate">
                    <div className="font-bold">{fac.name}</div>
                    <div className="text-[8px] opacity-60 truncate">{fac.description}</div>
                  </div>
                </button>
              );
            })}
          </div>
        ) : (
          <div className="text-slate-500 text-[10px] italic font-mono p-3 bg-slate-950/45 rounded-2xl border border-slate-900">
            Memuat daftar master fasilitas...
          </div>
        )}
      </div>

      <div className="space-y-1 font-sans">
        <label className="text-[10px] uppercase font-bold tracking-wider text-slate-400 font-mono block mb-1">Foto Sampul Utama / Gallery Properti</label>
        
        {formData.image_url && formData.image_url.trim() !== '' ? (
          <div className="relative rounded-2xl overflow-hidden border border-slate-800 bg-slate-950 p-2 group">
            <img 
              src={formData.image_url} 
              alt="Pratinjau Sampul" 
              className="w-full h-40 object-cover rounded-xl"
            />
            <div className="absolute inset-0 bg-black/60 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center gap-2">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="p-2 bg-slate-850 hover:bg-slate-750 text-white rounded-xl text-xs font-bold font-mono transition shadow-lg cursor-pointer border border-slate-755"
              >
                Ganti Gambar
              </button>
              <button
                type="button"
                onClick={handleRemoveImage}
                className="p-2 bg-red-650 hover:bg-red-550 text-white rounded-xl text-xs font-bold font-mono transition shadow-lg flex items-center gap-1 cursor-pointer"
              >
                <Trash2 size={12} />
                Hapus
              </button>
            </div>
          </div>
        ) : (
          <div 
            onClick={() => fileInputRef.current?.click()}
            className="border border-dashed border-slate-800 hover:border-amber-500/50 bg-slate-950 p-6 rounded-2xl text-center cursor-pointer transition-all flex flex-col items-center justify-center gap-2 group"
          >
            <UploadCloud size={24} className="text-slate-500 group-hover:text-amber-500 transition-colors animate-pulse" />
            <div>
              <span className="text-slate-300 block font-bold text-xs font-sans group-hover:text-amber-500 transition-colors">Pilih & Upload Gambar Utama</span>
              <span className="text-[9px] text-slate-500 font-mono block mt-1">Ekstensi PNG, JPG, JPEG (Maksimal 5MB)</span>
            </div>
          </div>
        )}
        <input 
          type="file"
          ref={fileInputRef}
          onChange={handleFileChange}
          accept="image/*"
          className="hidden"
        />
      </div>

      <div className="space-y-1.5 font-sans">
        <label className="text-[10px] uppercase font-bold tracking-wider text-slate-400 font-mono block">Foto Galeri Pendukung / Foto Konten (Maksimal 4 Gambar)</label>
        
        {/* Existing gallery images grid */}
        <div className="grid grid-cols-4 gap-2">
          {formData.images.filter(img => typeof img === 'string' && img.trim() !== '').map((img, idx) => (
            <div key={idx} className="relative rounded-xl overflow-hidden border border-slate-800 bg-slate-950 aspect-video group">
              <img 
                src={img} 
                alt={`Galeri ${idx + 1}`} 
                className="w-full h-full object-cover"
              />
              <div className="absolute inset-0 bg-black/75 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
                <button
                  type="button"
                  onClick={() => handleRemoveGalleryImage(idx)}
                  className="p-1.5 bg-red-600 hover:bg-red-500 text-white rounded-lg transition-colors cursor-pointer"
                  title="Hapus Foto"
                >
                  <Trash2 size={12} />
                </button>
              </div>
            </div>
          ))}

          {formData.images.length < 4 && (
            <div 
              onClick={() => galleryInputRef.current?.click()}
              className="border border-dashed border-slate-800 hover:border-amber-500/50 bg-slate-950 rounded-xl aspect-video flex flex-col items-center justify-center cursor-pointer transition group"
            >
              <UploadCloud size={16} className="text-slate-500 group-hover:text-amber-500 transition-colors animate-pulse" />
              <span className="text-[9px] text-slate-400 mt-1 font-bold group-hover:text-amber-500 transition-colors">Tambah Foto</span>
            </div>
          )}
        </div>
        
        <input 
          type="file"
          ref={galleryInputRef}
          onChange={handleGalleryFileChange}
          accept="image/*"
          multiple
          className="hidden"
        />
      </div>

      {/* Interactive Map Coordinate Pinpoint Picker */}
      <div className="space-y-2 border border-slate-800 bg-slate-950/60 p-3.5 rounded-2xl">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <div className="flex items-center gap-1.5">
            <MapPin size={14} className="text-amber-500" />
            <label className="text-[10px] uppercase font-bold tracking-wider text-slate-300 font-mono">
              Titik Koordinat GPS & Peta Properti
            </label>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={handleGetDeviceGPSInForm}
              className="px-2 py-1 bg-slate-900 hover:bg-slate-800 text-amber-400 rounded-lg text-[9px] font-mono font-bold flex items-center gap-1 transition border border-slate-700 cursor-pointer"
            >
              <Navigation size={10} />
              <span>GPS Saya</span>
            </button>
          </div>
        </div>

        {/* Google Maps Smart Paste Input */}
        <div className="space-y-1.5 bg-slate-900/90 border border-amber-500/30 p-2.5 rounded-xl">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-1.5 text-amber-400 text-[10px] font-bold">
              <Link2 size={12} />
              <span>Smart Paste Google Maps (Link atau Koordinat)</span>
            </div>
            <span className="text-[9px] text-slate-400 font-mono">Auto-detect & Koreksi Belahan Bumi</span>
          </div>
          <input
            type="text"
            value={gmapsInput}
            onChange={(e) => handleGmapsPaste(e.target.value)}
            placeholder="Tempel link GMaps (https://maps.app.goo.gl/... atau @-6.162249,106.865001 atau 6.162249, 106.865001)..."
            className="w-full bg-slate-950 border border-slate-800 focus:border-amber-500 px-2.5 py-1.5 rounded-lg text-[10px] text-slate-200 outline-none font-mono"
          />
          {gmapsSuccessMsg && (
            <div className="flex items-center gap-1.5 text-emerald-400 text-[9px] font-bold mt-1 bg-emerald-950/40 border border-emerald-800/60 px-2 py-1 rounded-md">
              <CheckCircle2 size={11} className="shrink-0" />
              <span>{gmapsSuccessMsg}</span>
            </div>
          )}
        </div>

        {/* Quick Search on Mini Map */}
        <div className="flex gap-1.5">
          <input
            type="text"
            value={searchLocationQuery}
            onChange={(e) => setSearchLocationQuery(e.target.value)}
            placeholder="Cari jalan / gedung di peta..."
            className="flex-1 bg-slate-900 border border-slate-800 px-2.5 py-1.5 rounded-xl text-[10px] text-slate-200 outline-none focus:border-amber-500"
          />
          <button
            type="button"
            onClick={handleSearchAddressOnMiniMap}
            disabled={isSearchingLocation}
            className="px-3 py-1.5 bg-amber-500 hover:bg-amber-400 text-black rounded-xl text-[10px] font-bold transition flex items-center gap-1 cursor-pointer disabled:opacity-50"
          >
            {isSearchingLocation ? <RotateCw size={10} className="animate-spin" /> : <Search size={10} />}
            <span>Cari</span>
          </button>
        </div>

        {/* Mini Map Container */}
        <div className="w-full h-44 rounded-xl overflow-hidden border border-slate-800 relative shadow-inner">
          <div ref={miniMapContainerRef} className="w-full h-full" />
          <div className="absolute bottom-2 left-2 z-[400] bg-black/80 backdrop-blur-xs border border-white/10 px-2 py-1 rounded-lg text-[9px] text-slate-300 font-mono">
            💡 Geser pin atau klik peta untuk memindahkan titik
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3 pt-1">
          <div className="space-y-1">
            <div className="flex items-center justify-between">
              <label className="text-[9px] uppercase font-bold tracking-wider text-slate-400 font-mono">Latitude GPS</label>
              {formData.lat > 0 && formData.lng >= 95 && formData.lng <= 142 && (
                <span className="text-[9px] text-amber-400 font-mono font-bold">💡 Diubah ke {(-Math.abs(formData.lat)).toFixed(6)}</span>
              )}
            </div>
            <input 
              type="number" 
              step="any"
              value={formData.lat}
              onChange={(e) => {
                const val = parseFloat(e.target.value);
                setFormData({ ...formData, lat: isNaN(val) ? 0 : val });
              }}
              onBlur={() => {
                const norm = normalizeCoordinatePair(formData.lat, formData.lng);
                if (norm) {
                  setFormData(prev => ({ ...prev, lat: norm.lat, lng: norm.lng }));
                }
              }}
              className="w-full bg-slate-900 border border-slate-800 p-2 rounded-xl text-slate-200 font-mono text-[11px] font-bold"
            />
            <p className="text-[8px] text-slate-500">Jakarta & Jawa berada di selatan khatulistiwa (angka minus, contoh: -6.162249)</p>
          </div>

          <div className="space-y-1">
            <label className="text-[9px] uppercase font-bold tracking-wider text-slate-400 font-mono">Longitude GPS</label>
            <input 
              type="number" 
              step="any"
              value={formData.lng}
              onChange={(e) => {
                const val = parseFloat(e.target.value);
                setFormData({ ...formData, lng: isNaN(val) ? 0 : val });
              }}
              onBlur={() => {
                const norm = normalizeCoordinatePair(formData.lat, formData.lng);
                if (norm) {
                  setFormData(prev => ({ ...prev, lat: norm.lat, lng: norm.lng }));
                }
              }}
              className="w-full bg-slate-900 border border-slate-800 p-2 rounded-xl text-slate-200 font-mono text-[11px] font-bold"
            />
            <p className="text-[8px] text-slate-500">Bujur timur Indonesia (angka positif, contoh: 106.865001)</p>
          </div>
        </div>
      </div>

      <div className="space-y-2 border-t border-slate-800/60 pt-4">
        <h3 className="text-slate-300 font-bold font-display text-[11px] uppercase tracking-wider text-amber-500">Metadata Tambahan & Informasi Detail</h3>
        
        <div className="space-y-1">
          <label className="text-[10px] uppercase font-bold tracking-wider text-slate-400 font-mono">Deskripsi Properti</label>
          <textarea
            value={formData.description}
            onChange={(e) => setFormData({ ...formData, description: e.target.value })}
            placeholder="Deskripsi detail properti..."
            rows={3}
            className="w-full bg-slate-950 border border-slate-800 p-2 rounded-xl text-slate-200 outline-none focus:border-amber-500 resize-none"
          />
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <label className="text-[10px] uppercase font-bold tracking-wider text-slate-400 font-mono">Aturan Tambahan Penghuni</label>
            <textarea
              value={formData.additional_rules}
              onChange={(e) => setFormData({ ...formData, additional_rules: e.target.value })}
              placeholder="1. Aturan satu..."
              rows={3}
              className="w-full bg-slate-950 border border-slate-800 p-2 rounded-xl text-slate-200 outline-none focus:border-amber-500 text-[10px] leading-relaxed resize-none"
            />
          </div>

          <div className="space-y-1">
            <label className="text-[10px] uppercase font-bold tracking-wider text-slate-400 font-mono">Kebijakan Hunian</label>
            <textarea
              value={formData.policies}
              onChange={(e) => setFormData({ ...formData, policies: e.target.value })}
              placeholder="Kebijakan pembatalan, pembayaran..."
              rows={3}
              className="w-full bg-slate-950 border border-slate-800 p-2 rounded-xl text-slate-200 outline-none focus:border-amber-500 text-[10px] leading-relaxed resize-none"
            />
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <label className="text-[10px] uppercase font-bold tracking-wider text-slate-400 font-mono">Ketentuan Sewa</label>
            <textarea
              value={formData.terms}
              onChange={(e) => setFormData({ ...formData, terms: e.target.value })}
              placeholder="Ketentuan deposit, denda..."
              rows={3}
              className="w-full bg-slate-950 border border-slate-800 p-2 rounded-xl text-slate-200 outline-none focus:border-amber-500 text-[10px] leading-relaxed resize-none"
            />
          </div>

          <div className="space-y-1">
            <label className="text-[10px] uppercase font-bold tracking-wider text-slate-400 font-mono">Tata Tertib Hunian</label>
            <textarea
              value={formData.regulations}
              onChange={(e) => setFormData({ ...formData, regulations: e.target.value })}
              placeholder="Tata tertib jam malam, fasilitas..."
              rows={3}
              className="w-full bg-slate-950 border border-slate-800 p-2 rounded-xl text-slate-200 outline-none focus:border-amber-500 text-[10px] leading-relaxed resize-none"
            />
          </div>
        </div>

        {/* Pemesanan ke Airbnb & Link Airbnb Properti / Kamar */}
        <div className="bg-[#FF385C]/10 p-4 rounded-2xl border border-[#FF385C]/30 space-y-3 mt-2">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <div className="w-7 h-7 rounded-xl bg-[#FF385C] text-white flex items-center justify-center shrink-0 mt-0.5 shadow-sm">
                <svg className="w-4 h-4 fill-current" viewBox="0 0 32 32">
                  <path d="M16 1c2.008 0 3.463.963 4.751 3.269l.533 1.025c1.954 3.83 6.114 12.54 7.1 14.836l.145.353c.667 1.591.91 2.472.96 3.396l.011.315c0 4.298-3.322 7.806-7.5 7.806-3.13 0-5.836-1.956-6.953-4.758l-.147-.384-.131-.383C13.782 29.28 11.027 31.25 7.8 31.25 3.522 31.25.2 27.742.2 23.444c0-1.127.283-2.222.844-3.332l.272-.505c1.036-1.84 5.37-10.824 7.382-14.814l.551-1.058C10.537 1.963 11.992 1 14 1zm0 2c-1.11 0-2.072.585-3.082 2.387l-.46.884c-1.97 3.908-6.241 12.782-7.243 14.562l-.213.394c-.426.84-.602 1.623-.602 2.217 0 3.197 2.483 5.806 5.6 5.806 2.502 0 4.678-1.637 5.385-4.084l.113-.424.113-.424C12.392 20.355 13.9 18.5 16 18.5s3.608 1.855 4.194 5.815l.113.424.113.424c.707 2.447 2.883 4.084 5.385 4.084 3.117 0 5.6-2.609 5.6-5.806 0-.594-.176-1.377-.602-2.217l-.213-.394c-1.002-1.78-5.273-10.654-7.243-14.562l-.46-.884C21.072 3.585 20.11 3 19 3zm0 17.5c-1.105 0-2 .895-2 2s.895 2 2 2 2-.895 2-2-.895-2-2-2z" />
                </svg>
              </div>
              <div>
                <h4 className="text-[11px] font-extrabold text-white uppercase font-mono tracking-wide">
                  Pemesanan ke Airbnb (Properti & Default Kamar)
                </h4>
                <p className="text-[9px] text-slate-300 mt-0.5 leading-relaxed">
                  Aktifkan jika properti kos ini menyediakan opsi pemesanan via Airbnb. Anda juga dapat mengatur link Airbnb spesifik per kamar di menu Manajemen Kamar.
                </p>
              </div>
            </div>
            <input
              type="checkbox"
              checked={formData.is_airbnb_enabled}
              onChange={(e) => setFormData({ ...formData, is_airbnb_enabled: e.target.checked })}
              className="w-4 h-4 accent-[#FF385C] cursor-pointer shrink-0"
            />
          </div>

          <div className="space-y-1.5 pt-1">
            <div className="flex items-center justify-between">
              <label className="text-[10px] uppercase font-bold tracking-wider text-rose-300 font-mono">
                Link Airbnb Properti / Profil Host (URL)
              </label>
              {formData.airbnb_url.trim() && (
                <a
                  href={formData.airbnb_url.trim().startsWith('http') ? formData.airbnb_url.trim() : `https://${formData.airbnb_url.trim()}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-[9px] font-bold text-[#FF385C] hover:underline flex items-center gap-1 font-mono"
                >
                  <span>Tes Buka Link Airbnb ↗</span>
                </a>
              )}
            </div>
            <input
              type="url"
              value={formData.airbnb_url}
              onChange={(e) => {
                const val = e.target.value;
                setFormData(prev => ({
                  ...prev,
                  airbnb_url: val,
                  is_airbnb_enabled: val.trim() ? true : prev.is_airbnb_enabled
                }));
              }}
              placeholder="https://www.airbnb.co.id/rooms/... atau https://www.airbnb.co.id/users/profile/..."
              className="w-full bg-slate-950 border border-[#FF385C]/40 focus:border-[#FF385C] p-2.5 rounded-xl text-slate-100 placeholder-slate-500 outline-none font-mono text-[11px]"
            />
          </div>
        </div>
      </div>

      <div className="flex gap-2 pt-2">
        <button
          type="button"
          disabled={isSaving}
          onClick={onCancel}
          className="flex-1 py-2 rounded-xl border border-white/10 hover:bg-white/5 text-slate-300 font-bold transition-all duration-200 cursor-pointer disabled:opacity-50"
        >
          Batalkan
        </button>
        <button
          type="submit"
          disabled={isSaving}
          className="flex-1 py-2 rounded-xl bg-amber-500 hover:bg-amber-450 border border-amber-500 text-black font-extrabold transition-all duration-200 cursor-pointer text-[11px] disabled:opacity-50 flex items-center justify-center gap-1.5"
        >
          {isSaving ? (
            <>
              <RotateCw className="animate-spin animate-infinite" size={14} />
              <span>Menyimpan...</span>
            </>
          ) : (
            property ? 'Simpan Perubahan' : 'Buat Baru'
          )}
        </button>
      </div>
    </form>
  );
};

export default PropertyForm;
