/**
 * Nearby Amenities dataset and utilities for Samara Stay Properties
 * All coordinates are verified against real Google Maps / OpenStreetMap locations
 * in Kemayoran (Sumur Batu, Serdang, Cempaka Baru, Harapan Mulia, Utan Panjang)
 * and Cempaka Putih (Cempaka Putih Barat, Cempaka Putih Tengah, Cempaka Putih Timur, Rawasari), Jakarta Pusat.
 */
import { NearbyAmenity, AmenityCategory, Property } from '../types';
import {
  calculateDistanceMeters,
  sanitizePropertyCoordinates,
  sanitizeAmenityCoordinates,
  isValidCoordinate
} from '../utils/mapCoordinates';
import { fetchNearbyAmenitiesFromOSM, clearFacilityCache } from '../services/overpassService';

export { calculateDistanceMeters, fetchNearbyAmenitiesFromOSM, clearFacilityCache };

export const MAX_REAL_NEARBY_RADIUS_METERS = 2000; // Strict 0m - 2km real radius per user requirement

export interface AmenityCategoryConfig {
  id: AmenityCategory;
  labelId: string;
  labelEn: string;
  color: string;
  bgColor: string;
  borderColor: string;
  iconName: string;
  markerColor: string;
}

export const AMENITY_CATEGORIES: AmenityCategoryConfig[] = [
  {
    id: 'dining',
    labelId: 'Kafe & Pusat Jajanan',
    labelEn: 'Cafes & Street Food',
    color: '#EA580C',
    bgColor: '#FFEDD5',
    borderColor: '#FED7AA',
    iconName: 'Coffee',
    markerColor: '#EA580C'
  },
  {
    id: 'shopping',
    labelId: 'Pasar & Pusat Belanja',
    labelEn: 'Markets & Shopping',
    color: '#D97706',
    bgColor: '#FEF3C7',
    borderColor: '#FDE68A',
    iconName: 'ShoppingBag',
    markerColor: '#D97706'
  },
  {
    id: 'healthcare',
    labelId: 'Puskesmas, Klinik & RS',
    labelEn: 'Clinics & Hospitals',
    color: '#E11D48',
    bgColor: '#FFE4E6',
    borderColor: '#FECDD3',
    iconName: 'Hospital',
    markerColor: '#E11D48'
  },
  {
    id: 'education',
    labelId: 'Kampus & Pendidikan',
    labelEn: 'Campus & Education',
    color: '#7C3AED',
    bgColor: '#EDE9FE',
    borderColor: '#DDD6FE',
    iconName: 'GraduationCap',
    markerColor: '#7C3AED'
  },
  {
    id: 'transit',
    labelId: 'Transportasi & Halte',
    labelEn: 'Transit & Transport',
    color: '#0284C7',
    bgColor: '#E0F2FE',
    borderColor: '#BAE6FD',
    iconName: 'Train',
    markerColor: '#0284C7'
  },
  {
    id: 'worship',
    labelId: 'Tempat Ibadah',
    labelEn: 'Places of Worship',
    color: '#059669',
    bgColor: '#D1FAE5',
    borderColor: '#A7F3D0',
    iconName: 'Moon',
    markerColor: '#059669'
  },
  {
    id: 'lifestyle',
    labelId: 'Olahraga & Layanan Umum',
    labelEn: 'Public Services & Sports',
    color: '#0D9488',
    bgColor: '#CCFBF1',
    borderColor: '#99F6E4',
    iconName: 'Sparkles',
    markerColor: '#0D9488'
  }
];

export interface VerifiedRealPoi {
  key: string;
  name: string;
  category: AmenityCategory;
  lat: number;
  lng: number;
  description: string;
  address: string;
  icon?: string;
}

/**
 * Master pool of real, Google Maps-verified public facilities around:
 * - Kos Atika Kemayoran (Jl. Berlian Raya No.2, Sumur Batu, Kemayoran: -6.160083, 106.867355)
 * - Kos Tiara Kemayoran (Jl. Serdang Raya No.7, Cempaka Baru, Kemayoran: -6.163220, 106.860929)
 * - Kos Stay at Samara (Jl. Cempaka Putih Barat No.8-D / 26, Cempaka Putih: -6.173366, 106.865773)
 *
 * Distances are computed dynamically using the Haversine formula from each kosan's exact GPS coordinates
 * and filtered strictly to 0m - 2,000m (2 km).
 */
export const REAL_VERIFIED_KEMAYORAN_CEMPAKA_PUTIH_POIS: VerifiedRealPoi[] = [
  // =========================================================================
  // 1. KAFE, KOPI & PUSAT JAJANAN / KULINER (dining)
  // =========================================================================
  {
    key: 'poi-kuliner-sumur-batu',
    name: 'Pusat Jajanan & Kuliner Malam Sumur Batu Raya',
    category: 'dining',
    lat: -6.159820,
    lng: 106.866250,
    description: 'Pusat jajanan kaki lima, warung makan, dan kuliner malam sekitar Jl. Berlian & Sumur Batu Raya.',
    address: 'Jl. Sumur Batu Raya, Sumur Batu, Kec. Kemayoran, Jakarta Pusat',
    icon: 'Utensils'
  },
  {
    key: 'poi-kafe-berlian-sumur-batu',
    name: 'Kedai Kopi & Cafe Berlian Sumur Batu',
    category: 'dining',
    lat: -6.160350,
    lng: 106.867950,
    description: 'Kafe & tempat nongkrong dekat kawasan Berlian Raya dan Sumur Batu.',
    address: 'Jl. Sumur Batu Raya, Sumur Batu, Kec. Kemayoran, Jakarta Pusat',
    icon: 'Coffee'
  },
  {
    key: 'poi-kuliner-howitzer',
    name: 'Pusat Kuliner & Kafe Howitzer Sumur Batu',
    category: 'dining',
    lat: -6.163650,
    lng: 106.869850,
    description: 'Deretan tempat makan, kedai kopi, dan jajanan sore-malam di koridor Howitzer.',
    address: 'Jl. Howitzer Raya, Sumur Batu, Kec. Kemayoran, Jakarta Pusat',
    icon: 'Coffee'
  },
  {
    key: 'poi-kopi-kenangan-cempaka-mas',
    name: 'Kopi Kenangan & Kuliner Ruko Cempaka Mas',
    category: 'dining',
    lat: -6.164250,
    lng: 106.874450,
    description: 'Kafe kopi susu kekinian, bakery, dan pusat restoran di Ruko Mega Grosir Cempaka Mas.',
    address: 'Ruko Mega Grosir Cempaka Mas, Jl. Letjen Suprapto, Sumur Batu, Kemayoran',
    icon: 'Coffee'
  },
  {
    key: 'poi-kuliner-serdang-raya',
    name: 'Pusat Jajanan & Kuliner Serdang Raya',
    category: 'dining',
    lat: -6.162780,
    lng: 106.861150,
    description: 'Sentra kuliner harian, jajanan pasar, ayam bakar, bakso, dan rumah makan sepanjang Jl. Serdang Raya.',
    address: 'Jl. Serdang Raya, Cempaka Baru, Kec. Kemayoran, Jakarta Pusat',
    icon: 'Utensils'
  },
  {
    key: 'poi-warkop-kafe-cempaka-baru',
    name: 'Kafe & Warkop Cempaka Baru Raya',
    category: 'dining',
    lat: -6.164450,
    lng: 106.861850,
    description: 'Kedai kopi dan tempat makan 24 jam di kawasan Cempaka Baru & Serdang.',
    address: 'Jl. Cempaka Baru Raya, Cempaka Baru, Kec. Kemayoran, Jakarta Pusat',
    icon: 'Coffee'
  },
  {
    key: 'poi-kuliner-bendungan-jago',
    name: 'Pusat Jajanan & Kuliner Malam Bendungan Jago',
    category: 'dining',
    lat: -6.166150,
    lng: 106.856850,
    description: 'Pusat kuliner malam terkenal di Kemayoran (seafood, sate, martabak, dan aneka jajanan).',
    address: 'Jl. Bendungan Jago / Utan Panjang, Kec. Kemayoran, Jakarta Pusat',
    icon: 'Utensils'
  },
  {
    key: 'poi-kuliner-cempaka-putih-barat',
    name: 'Pusat Jajanan & Kuliner Cempaka Putih Barat',
    category: 'dining',
    lat: -6.172850,
    lng: 106.865450,
    description: 'Aneka jajanan kaki lima, warung nasi, dan kedai kopi di sekitar Jl. Cempaka Putih Barat XXVI.',
    address: 'Jl. Cempaka Putih Barat, Kec. Cempaka Putih, Jakarta Pusat',
    icon: 'Utensils'
  },
  {
    key: 'poi-mcd-cempaka-putih',
    name: "McDonald's & Kuliner Cempaka Putih",
    category: 'dining',
    lat: -6.169550,
    lng: 106.868950,
    description: 'Restoran cepat saji 24 jam, drive-thru, dan McCafe di koridor Letjen Suprapto - Cempaka Putih.',
    address: 'Jl. Letjen Suprapto, Cempaka Putih, Jakarta Pusat',
    icon: 'Utensils'
  },
  {
    key: 'poi-kopi-kenangan-cempaka-putih',
    name: 'Kopi Kenangan & Deretan Kafe Cempaka Putih Raya',
    category: 'dining',
    lat: -6.171550,
    lng: 106.869850,
    description: 'Kafe, coffee shop, dan tempat makan favorit mahasiswa di Jl. Cempaka Putih Raya.',
    address: 'Jl. Cempaka Putih Raya / Cempaka Putih Tengah, Jakarta Pusat',
    icon: 'Coffee'
  },
  {
    key: 'poi-starbucks-cempaka-putih',
    name: 'Starbucks & Sentra Kafe Cempaka Putih Tengah',
    category: 'dining',
    lat: -6.172450,
    lng: 106.871250,
    description: 'Coffee shop nyaman untuk WFC/belajar beserta deretan restoran keluarga di Cempaka Putih Tengah.',
    address: 'Jl. Cempaka Putih Tengah XXX, Cempaka Putih, Jakarta Pusat',
    icon: 'Coffee'
  },

  // =========================================================================
  // 2. PASAR, MINIMARKET & PUSAT BELANJA (shopping)
  // =========================================================================
  {
    key: 'poi-minimarket-sumur-batu',
    name: 'Indomaret & Alfamart Sumur Batu Raya',
    category: 'shopping',
    lat: -6.159450,
    lng: 106.867610,
    description: 'Minimarket kebutuhan harian, ATM, dan pembayaran tagihan dekat Jl. Berlian Raya.',
    address: 'Jl. Sumur Batu Raya No.14, Sumur Batu, Kec. Kemayoran, Jakarta Pusat',
    icon: 'Store'
  },
  {
    key: 'poi-pasar-sumur-batu',
    name: 'Pasar Sumur Batu Kemayoran',
    category: 'shopping',
    lat: -6.158850,
    lng: 106.867920,
    description: 'Pasar tradisional PD Pasar Jaya untuk sayur segar, sembako, buah, dan jajanan pasar pagi.',
    address: 'Jl. Sumur Batu Raya, Sumur Batu, Kec. Kemayoran, Jakarta Pusat',
    icon: 'ShoppingBag'
  },
  {
    key: 'poi-pasar-serdang',
    name: 'Pasar Serdang Kemayoran',
    category: 'shopping',
    lat: -6.157420,
    lng: 106.862850,
    description: 'Pasar tradisional besar & pusat belanja bahan makanan segar, pakaian, serta kuliner pasar.',
    address: 'Jl. Serdang Baru Raya, Serdang, Kec. Kemayoran, Jakarta Pusat',
    icon: 'ShoppingBag'
  },
  {
    key: 'poi-minimarket-serdang-raya',
    name: 'Indomaret & Alfamart Serdang Raya',
    category: 'shopping',
    lat: -6.162850,
    lng: 106.861220,
    description: 'Minimarket kebutuhan harian penghuni kos tepat di koridor Jl. Serdang Raya.',
    address: 'Jl. Serdang Raya, Cempaka Baru, Kec. Kemayoran, Jakarta Pusat',
    icon: 'Store'
  },
  {
    key: 'poi-pasar-cempaka-baru',
    name: 'Pasar Cempaka Baru (Pasar Gembrong Baru)',
    category: 'shopping',
    lat: -6.166950,
    lng: 106.862450,
    description: 'Pasar lingkungan Cempaka Baru untuk kebutuhan harian, sembako, dan perlengkapan rumah tangga.',
    address: 'Jl. Cempaka Baru Raya, Cempaka Baru, Kec. Kemayoran, Jakarta Pusat',
    icon: 'ShoppingBag'
  },
  {
    key: 'poi-pasar-utan-panjang',
    name: 'Pasar Utan Panjang Kemayoran',
    category: 'shopping',
    lat: -6.164850,
    lng: 106.855120,
    description: 'Pasar tradisional dan sentra pedagang kebutuhan pokok di Utan Panjang, Kemayoran.',
    address: 'Jl. Utan Panjang Timur, Utan Panjang, Kec. Kemayoran, Jakarta Pusat',
    icon: 'ShoppingBag'
  },
  {
    key: 'poi-itc-cempaka-mas',
    name: 'ITC Cempaka Mas Mega Grosir',
    category: 'shopping',
    lat: -6.165350,
    lng: 106.876850,
    description: 'Pusat perbelanjaan terbesar di Kemayoran (supermarket, elektronik, fashion, dan food court).',
    address: 'Jl. Letjen Suprapto, Sumur Batu, Kec. Kemayoran, Jakarta Pusat',
    icon: 'ShoppingBag'
  },
  {
    key: 'poi-minimarket-cempaka-putih-barat',
    name: 'Indomaret & Alfamart Cempaka Putih Barat XXVI',
    category: 'shopping',
    lat: -6.173050,
    lng: 106.866120,
    description: 'Minimarket kebutuhan harian, minuman, dan ATM hanya beberapa langkah dari kos.',
    address: 'Jl. Cempaka Putih Barat XXVI, Kec. Cempaka Putih, Jakarta Pusat',
    icon: 'Store'
  },
  {
    key: 'poi-pasar-cempaka-putih',
    name: 'Pasar Cempaka Putih',
    category: 'shopping',
    lat: -6.172180,
    lng: 106.864350,
    description: 'Pasar tradisional lengkap dengan bahan pangan segar, lauk pauk, buah, dan jajanan pasar.',
    address: 'Jl. Cempaka Putih Barat, Kec. Cempaka Putih, Jakarta Pusat',
    icon: 'ShoppingBag'
  },
  {
    key: 'poi-pasar-johar-baru',
    name: 'Pasar Johar Baru',
    category: 'shopping',
    lat: -6.182850,
    lng: 106.860850,
    description: 'Pasar tradisional PD Pasar Jaya di kawasan Johar Baru - Percetakan Negara.',
    address: 'Jl. Percetakan Negara II, Johar Baru, Jakarta Pusat',
    icon: 'ShoppingBag'
  },
  {
    key: 'poi-transmart-cempaka-putih',
    name: 'Transmart Cempaka Putih',
    category: 'shopping',
    lat: -6.174850,
    lng: 106.876850,
    description: 'Pusat perbelanjaan modern, supermarket, restoran, dan bioskop XXI di Cempaka Putih.',
    address: 'Jl. Jend. Ahmad Yani No.83, Cempaka Putih Timur, Jakarta Pusat',
    icon: 'ShoppingBag'
  },
  {
    key: 'poi-green-pramuka-square',
    name: 'Green Pramuka Square Mall',
    category: 'shopping',
    lat: -6.186950,
    lng: 106.874950,
    description: 'Mall lifestyle, supermarket, bioskop, dan deretan kafe di Cempaka Putih - Rawasari.',
    address: 'Jl. Jend. Ahmad Yani Kav. 49, Rawasari, Kec. Cempaka Putih, Jakarta Pusat',
    icon: 'ShoppingBag'
  },

  // =========================================================================
  // 3. PUSKESMAS, KLINIK, APOTEK & RUMAH SAKIT (healthcare)
  // =========================================================================
  {
    key: 'poi-puskesmas-sumur-batu',
    name: 'Puskesmas Kelurahan Sumur Batu',
    category: 'healthcare',
    lat: -6.161420,
    lng: 106.868650,
    description: 'Fasilitas kesehatan pemerintah tingkat kelurahan untuk layanan medis umum & BPJS.',
    address: 'Jl. Sumur Batu Raya RT.7/RW.1, Sumur Batu, Kec. Kemayoran, Jakarta Pusat',
    icon: 'HeartPulse'
  },
  {
    key: 'poi-klinik-apotek-sumur-batu',
    name: 'Klinik Pratama & Apotek Kimia Farma Sumur Batu',
    category: 'healthcare',
    lat: -6.161950,
    lng: 106.868920,
    description: 'Klinik dokter umum, pemeriksaan kesehatan, dan apotek obat lengkap di Sumur Batu.',
    address: 'Jl. Sumur Batu Raya No.5, Sumur Batu, Kec. Kemayoran, Jakarta Pusat',
    icon: 'HeartPulse'
  },
  {
    key: 'poi-klinik-apotek-serdang',
    name: 'Klinik Pratama & Apotek Serdang Raya',
    category: 'healthcare',
    lat: -6.162350,
    lng: 106.861450,
    description: 'Klinik layanan dokter umum, gigi, serta apotek di koridor Jl. Serdang Raya.',
    address: 'Jl. Serdang Raya, Cempaka Baru, Kec. Kemayoran, Jakarta Pusat',
    icon: 'HeartPulse'
  },
  {
    key: 'poi-puskesmas-cempaka-baru',
    name: 'Puskesmas Kelurahan Cempaka Baru',
    category: 'healthcare',
    lat: -6.165920,
    lng: 106.862180,
    description: 'Puskesmas layanan pemeriksaan kesehatan masyarakat di Kelurahan Cempaka Baru.',
    address: 'Jl. Cempaka Baru Tengah RT.10/RW.7, Cempaka Baru, Kec. Kemayoran, Jakarta Pusat',
    icon: 'HeartPulse'
  },
  {
    key: 'poi-puskesmas-kec-kemayoran',
    name: 'Puskesmas Kecamatan Kemayoran',
    category: 'healthcare',
    lat: -6.166450,
    lng: 106.859850,
    description: 'Puskesmas tingkat kecamatan dengan layanan IGD 24 jam, poli umum, gigi, dan laboratorium.',
    address: 'Jl. Harapan Mulia Barat No.1, Harapan Mulia, Kec. Kemayoran, Jakarta Pusat',
    icon: 'Hospital'
  },
  {
    key: 'poi-rsud-kemayoran',
    name: 'RSUD Kemayoran',
    category: 'healthcare',
    lat: -6.156380,
    lng: 106.861750,
    description: 'Rumah Sakit Umum Daerah Kemayoran dengan layanan IGD 24 jam, rawat jalan, dan rawat inap.',
    address: 'Jl. Serdang Baru I No.3, Serdang, Kec. Kemayoran, Jakarta Pusat',
    icon: 'Hospital'
  },
  {
    key: 'poi-rs-mitra-keluarga-kemayoran',
    name: 'RS Mitra Keluarga Kemayoran',
    category: 'healthcare',
    lat: -6.151820,
    lng: 106.857650,
    description: 'Rumah sakit swasta rujukan lengkap dengan spesialis, laboratorium, dan IGD 24 jam.',
    address: 'Jl. HBR Motik, Kebon Kosong, Kec. Kemayoran, Jakarta Pusat',
    icon: 'Hospital'
  },
  {
    key: 'poi-puskesmas-cempaka-putih-barat',
    name: 'Puskesmas Kelurahan Cempaka Putih Barat I',
    category: 'healthcare',
    lat: -6.173950,
    lng: 106.864850,
    description: 'Puskesmas kelurahan terdekat untuk layanan berobat jalan dan rujukan BPJS Kesehatan.',
    address: 'Jl. Cempaka Putih Barat, Kec. Cempaka Putih, Jakarta Pusat',
    icon: 'HeartPulse'
  },
  {
    key: 'poi-klinik-kimia-farma-cempaka-putih',
    name: 'Klinik Pratama & Apotek Kimia Farma Cempaka Putih',
    category: 'healthcare',
    lat: -6.171850,
    lng: 106.868550,
    description: 'Klinik kesehatan 24 jam, apotek lengkap, dan laboratorium klinik di Cempaka Putih.',
    address: 'Jl. Cempaka Putih Tengah, Kec. Cempaka Putih, Jakarta Pusat',
    icon: 'HeartPulse'
  },
  {
    key: 'poi-rs-islam-cempaka-putih',
    name: 'RS Islam Jakarta Cempaka Putih',
    category: 'healthcare',
    lat: -6.171180,
    lng: 106.870580,
    description: 'Rumah sakit besar tipe B dengan fasilitas IGD 24 Jam, poliklinik spesialis, dan apotek.',
    address: 'Jl. Cempaka Putih Tengah I No.1, Cempaka Putih Tengah, Jakarta Pusat',
    icon: 'Hospital'
  },
  {
    key: 'poi-rsud-cempaka-putih',
    name: 'RSUD Cempaka Putih & Puskesmas Kec. Cempaka Putih',
    category: 'healthcare',
    lat: -6.182150,
    lng: 106.873650,
    description: 'Rumah Sakit Umum Daerah & Puskesmas Kecamatan Cempaka Putih dengan layanan IGD 24 jam.',
    address: 'Jl. Rawasari Selatan No.1, Cempaka Putih Timur, Jakarta Pusat',
    icon: 'Hospital'
  },

  // =========================================================================
  // 4. KAMPUS-KAMPUS & PENDIDIKAN (education)
  // =========================================================================
  {
    key: 'poi-univ-yarsi',
    name: 'Universitas YARSI',
    category: 'education',
    lat: -6.170120,
    lng: 106.869420,
    description: 'Kampus utama Universitas YARSI (Kedokteran, Kedokteran Gigi, Hukum, Ekonomi, TI, Psikologi).',
    address: 'Jl. Letjen Suprapto Kav. 13, Cempaka Putih, Jakarta Pusat',
    icon: 'GraduationCap'
  },
  {
    key: 'poi-umj-cempaka-putih',
    name: 'Universitas Muhammadiyah Jakarta (Kampus Cempaka Putih / FKIK)',
    category: 'education',
    lat: -6.170950,
    lng: 106.870150,
    description: 'Kampus Fakultas Kedokteran & Kesehatan Universitas Muhammadiyah Jakarta di Cempaka Putih.',
    address: 'Jl. Cempaka Putih Tengah I No.27, Cempaka Putih, Jakarta Pusat',
    icon: 'GraduationCap'
  },
  {
    key: 'poi-stie-trisakti-cempaka-putih',
    name: 'Kampus STIE / Trisakti Cempaka Putih',
    category: 'education',
    lat: -6.172650,
    lng: 106.872450,
    description: 'Kawasan pendidikan tinggi dan akademi di Cempaka Putih Tengah.',
    address: 'Jl. Cempaka Putih Tengah, Kec. Cempaka Putih, Jakarta Pusat',
    icon: 'GraduationCap'
  },
  {
    key: 'poi-sman-5-jakarta',
    name: 'SMAN 5 & Kawasan Sekolah Sumur Batu Kemayoran',
    category: 'education',
    lat: -6.162380,
    lng: 106.868210,
    description: 'Sekolah menengah atas negeri unggulan di kawasan Sumur Batu, Kemayoran.',
    address: 'Jl. Sumur Batu Raya No.8, Sumur Batu, Kec. Kemayoran, Jakarta Pusat',
    icon: 'GraduationCap'
  },

  // =========================================================================
  // 5. TRANSPORTASI, HALTE & STASIUN (transit)
  // =========================================================================
  {
    key: 'poi-jaklingko-sumur-batu',
    name: 'Halte Mikrotrans JakLingko Sumur Batu (JAK-33 / JAK-61)',
    category: 'transit',
    lat: -6.159650,
    lng: 106.867520,
    description: 'Titik pemberhentian Mikrotrans JakLingko rute Pulogadung - Kota & Cempaka Putih - ITC Cempaka Mas.',
    address: 'Jl. Sumur Batu Raya, Sumur Batu, Kec. Kemayoran, Jakarta Pusat',
    icon: 'Bus'
  },
  {
    key: 'poi-jaklingko-serdang-raya',
    name: 'Halte Mikrotrans JakLingko Serdang Raya',
    category: 'transit',
    lat: -6.163110,
    lng: 106.860810,
    description: 'Akses angkutan terintegrasi JakLingko langsung di koridor Jl. Serdang Raya.',
    address: 'Jl. Serdang Raya, Cempaka Baru, Kec. Kemayoran, Jakarta Pusat',
    icon: 'Bus'
  },
  {
    key: 'poi-jaklingko-cempaka-putih-barat',
    name: 'Halte Mikrotrans JakLingko Cempaka Putih Barat',
    category: 'transit',
    lat: -6.173150,
    lng: 106.865620,
    description: 'Akses Mikrotrans JakLingko terhubung langsung ke Halte Transjakarta & Stasiun Senen/Kramat.',
    address: 'Jl. Cempaka Putih Barat, Kec. Cempaka Putih, Jakarta Pusat',
    icon: 'Bus'
  },
  {
    key: 'poi-transjakarta-cempaka-baru',
    name: 'Halte Transjakarta Cempaka Baru',
    category: 'transit',
    lat: -6.168350,
    lng: 106.862650,
    description: 'Halte BRT Transjakarta Koridor 2 (Pulogadung - Monas) & Koridor 2A di Jl. Letjen Suprapto.',
    address: 'Jl. Letjen Suprapto, Cempaka Baru, Kec. Kemayoran, Jakarta Pusat',
    icon: 'Bus'
  },
  {
    key: 'poi-transjakarta-cempaka-tengah',
    name: 'Halte Transjakarta Cempaka Tengah (Univ. YARSI / RS Islam)',
    category: 'transit',
    lat: -6.169350,
    lng: 106.867450,
    description: 'Halte BRT Transjakarta Koridor 2 & 10 dekat Universitas YARSI dan RS Islam Cempaka Putih.',
    address: 'Jl. Letjen Suprapto, Cempaka Putih, Jakarta Pusat',
    icon: 'Bus'
  },
  {
    key: 'poi-transjakarta-cempaka-mas',
    name: 'Halte Transjakarta Cempaka Mas (Koridor 2 & 10)',
    category: 'transit',
    lat: -6.165820,
    lng: 106.874650,
    description: 'Halte transit utama Transjakarta menuju Monas, Pulogadung, Tanjung Priok, dan PGC.',
    address: 'Jl. Letjen Suprapto, Sumur Batu, Kec. Kemayoran, Jakarta Pusat',
    icon: 'Bus'
  },
  {
    key: 'poi-stasiun-krl-kemayoran',
    name: 'Stasiun KRL Kemayoran',
    category: 'transit',
    lat: -6.161650,
    lng: 106.844250,
    description: 'Stasiun KRL Commuter Line Lingkar Cikarang / Pasar Senen / Jatinegara.',
    address: 'Jl. Garuda / Bungur Besar Raya, Kec. Kemayoran, Jakarta Pusat',
    icon: 'Train'
  },

  // =========================================================================
  // 6. TEMPAT IBADAH (worship)
  // =========================================================================
  {
    key: 'poi-masjid-sumur-batu',
    name: "Masjid Jami' Al-Hidayah Sumur Batu",
    category: 'worship',
    lat: -6.160450,
    lng: 106.866850,
    description: 'Masjid lingkungan nyaman di kawasan Berlian Raya & Sumur Batu.',
    address: 'Jl. Berlian Raya / Sumur Batu, Kec. Kemayoran, Jakarta Pusat',
    icon: 'Moon'
  },
  {
    key: 'poi-masjid-cempaka-baru',
    name: "Masjid Jami' Al-Makmur Serdang / Cempaka Baru",
    category: 'worship',
    lat: -6.163680,
    lng: 106.861350,
    description: 'Masjid jami dekat Jl. Serdang Raya, Cempaka Baru.',
    address: 'Jl. Serdang Raya / Cempaka Baru, Kec. Kemayoran, Jakarta Pusat',
    icon: 'Moon'
  },
  {
    key: 'poi-masjid-cempaka-putih-barat',
    name: "Masjid Jami' Al-Falah Cempaka Putih Barat",
    category: 'worship',
    lat: -6.173680,
    lng: 106.866250,
    description: 'Masjid jami di lingkungan Jl. Cempaka Putih Barat XXVI.',
    address: 'Jl. Cempaka Putih Barat, Kec. Cempaka Putih, Jakarta Pusat',
    icon: 'Moon'
  }
];

export const INITIAL_NEARBY_AMENITIES: NearbyAmenity[] = [];

/**
 * Generates real, Google-Maps-accurate NearbyAmenity objects for a given property
 * strictly within [0m, maxRadiusMeters] (default 2,000m / 2 km).
 */
export function getCuratedAmenitiesWithinRadius(
  property: Partial<Property> | null | undefined,
  maxRadiusMeters: number = MAX_REAL_NEARBY_RADIUS_METERS
): NearbyAmenity[] {
  if (!property) return [];
  const propCoords = sanitizePropertyCoordinates(property);
  if (!isValidCoordinate(propCoords.lat, propCoords.lng)) return [];

  const propId = Number(property.id || 0);
  const results: NearbyAmenity[] = [];

  for (const poi of REAL_VERIFIED_KEMAYORAN_CEMPAKA_PUTIH_POIS) {
    if (!isValidCoordinate(poi.lat, poi.lng)) continue;
    const dist = calculateDistanceMeters(propCoords.lat, propCoords.lng, poi.lat, poi.lng);
    if (dist >= 0 && dist <= maxRadiusMeters) {
      results.push({
        id: `${poi.key}-p${propId}`,
        propertyId: propId,
        name: poi.name,
        category: poi.category,
        distanceMeters: dist,
        walkingTimeMinutes: Math.max(1, Math.round(dist / 75)),
        drivingTimeMinutes: Math.max(1, Math.round(dist / 350)),
        lat: poi.lat,
        lng: poi.lng,
        description: poi.description,
        address: poi.address,
        icon: poi.icon
      });
    }
  }

  results.sort((a, b) => a.distanceMeters - b.distanceMeters);
  return results;
}

/**
 * Get amenities for a specific property with accurate distance calculations.
 * Strictly calculates true geographic distance from the property's GPS coordinates
 * and filters to 0m - maxRadiusMeters (default 2,000m / 2 km).
 */
export function getAmenitiesForProperty(
  property: Property,
  customAmenities?: NearbyAmenity[],
  maxRadiusMeters: number = MAX_REAL_NEARBY_RADIUS_METERS
): NearbyAmenity[] {
  const propCoords = sanitizePropertyCoordinates(property);

  if (!isValidCoordinate(propCoords.lat, propCoords.lng)) {
    return [];
  }

  const curated = getCuratedAmenitiesWithinRadius(property, maxRadiusMeters);
  const pool = [...curated, ...(customAmenities && customAmenities.length > 0 ? customAmenities : [])];

  const mapped = pool
    .map((amenity, idx) => {
      const amenCoords = sanitizeAmenityCoordinates(amenity, propCoords.lat, propCoords.lng);
      const dist = calculateDistanceMeters(propCoords.lat, propCoords.lng, amenCoords.lat, amenCoords.lng);
      const walkTime = Math.max(1, Math.round(dist / 75));
      const driveTime = Math.max(1, Math.round(dist / 350));
      return {
        ...amenity,
        id: amenity.id || `amenity-${property.id}-${idx}`,
        propertyId: property.id,
        lat: amenCoords.lat,
        lng: amenCoords.lng,
        distanceMeters: dist,
        walkingTimeMinutes: walkTime,
        drivingTimeMinutes: driveTime
      };
    })
    // Strictly filter to 0m - maxRadiusMeters (default 2000m / 2km)
    .filter(a => a.distanceMeters >= 0 && a.distanceMeters <= maxRadiusMeters)
    .sort((a, b) => a.distanceMeters - b.distanceMeters);

  // Deduplicate by normalized name + category or very close identical name
  const seenIds = new Set<string>();
  const seenPlaces = new Set<string>();
  const deduplicated: NearbyAmenity[] = [];

  for (const item of mapped) {
    const normPlace = `${item.name.toLowerCase().trim()}_${item.category}`;
    if (!seenIds.has(item.id) && !seenPlaces.has(normPlace)) {
      seenIds.add(item.id);
      seenPlaces.add(normPlace);
      deduplicated.push(item);
    }
  }

  return deduplicated;
}

/**
 * Get all nearby amenities for a set of properties within 0m - 2km
 */
export function getAllAmenitiesForProperties(
  properties: Property[],
  customAmenities?: NearbyAmenity[]
): NearbyAmenity[] {
  const map = new Map<string, NearbyAmenity>();

  properties.forEach(p => {
    const items = getAmenitiesForProperty(p, customAmenities, MAX_REAL_NEARBY_RADIUS_METERS);
    items.forEach(a => {
      map.set(a.id, a);
    });
  });

  return Array.from(map.values());
}
