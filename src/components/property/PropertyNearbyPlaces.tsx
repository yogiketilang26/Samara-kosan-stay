import React, { useState, useEffect, useMemo } from 'react';
import { Property, NearbyAmenity } from '../../types';
import { database } from '../../lib/supabase';
import {
  AMENITY_CATEGORIES,
  MAX_REAL_NEARBY_RADIUS_METERS,
  getCuratedAmenitiesWithinRadius,
  fetchNearbyAmenitiesFromOSM
} from '../../data/nearbyAmenities';
import {
  sanitizePropertyCoordinates,
  isValidCoordinate,
  calculateDistanceMeters
} from '../../utils/mapCoordinates';
import { getGoogleMapsDirectionsUrl, getGoogleMapsSearchUrl } from '../../utils/mapTiles';
import {
  MapPin,
  Navigation,
  Train,
  GraduationCap,
  Hospital,
  ShoppingBag,
  Coffee,
  Moon,
  ExternalLink,
  RotateCw,
  Compass,
  AlertCircle,
  Search
} from 'lucide-react';

interface PropertyNearbyPlacesProps {
  property: Property;
  onOpenFullMap?: () => void;
  onSelectAmenity?: (amenity: NearbyAmenity) => void;
  selectedAmenityId?: string | null;
  onAmenitiesLoaded?: (amenities: NearbyAmenity[]) => void;
}

export const PropertyNearbyPlaces: React.FC<PropertyNearbyPlacesProps> = ({
  property,
  onOpenFullMap,
  onSelectAmenity,
  selectedAmenityId,
  onAmenitiesLoaded
}) => {
  const [dbAmenities, setDbAmenities] = useState<NearbyAmenity[]>([]);
  const [osmAmenities, setOsmAmenities] = useState<NearbyAmenity[]>([]);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');

  const propCoords = useMemo(() => sanitizePropertyCoordinates(property), [property]);
  const hasValidCoords = isValidCoordinate(propCoords.lat, propCoords.lng);

  // Instant curated real 0m-2km amenities around this kosan's exact GPS coordinates
  const curatedRealAmenities = useMemo(() => {
    if (!hasValidCoords) return [];
    return getCuratedAmenitiesWithinRadius(property, MAX_REAL_NEARBY_RADIUS_METERS);
  }, [property, hasValidCoords]);

  // Fetch real amenities from Supabase and live OpenStreetMap within 0m - 2000m (2 km)
  useEffect(() => {
    let isMounted = true;
    setIsLoading(true);

    async function loadRealAmenities() {
      try {
        // 1. Fetch curated database amenities
        const dbItems = await database.fetchNearbyAmenities(property.id);
        if (isMounted) {
          setDbAmenities(dbItems || []);
        }

        // 2. If valid coordinates exist, scan live OpenStreetMap Overpass POIs within 2,000m (2 km)
        if (hasValidCoords) {
          const osmItems = await fetchNearbyAmenitiesFromOSM(
            property.id,
            propCoords.lat,
            propCoords.lng,
            MAX_REAL_NEARBY_RADIUS_METERS
          );
          if (isMounted) {
            setOsmAmenities(osmItems || []);
          }
        }
      } catch (err) {
        console.error('[PropertyNearbyPlaces] Failed loading amenities:', err);
      } finally {
        if (isMounted) {
          setIsLoading(false);
        }
      }
    }

    loadRealAmenities();

    return () => {
      isMounted = false;
    };
  }, [property.id, hasValidCoords, propCoords.lat, propCoords.lng]);

  // Merge and calculate exact real distances using Haversine strictly within 0m - 2000m (2 km)
  const verifiedAmenities = useMemo(() => {
    if (!hasValidCoords) return [];

    const map = new Map<string, NearbyAmenity>();

    const addCandidate = (a: NearbyAmenity) => {
      if (!isValidCoordinate(a.lat, a.lng)) return;
      const dist = calculateDistanceMeters(propCoords.lat, propCoords.lng, a.lat, a.lng);
      // STRICT 0m to 2,000m (2 km) filter per user requirement
      if (dist < 0 || dist > MAX_REAL_NEARBY_RADIUS_METERS) return;

      const normName = a.name.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
      const key = `${normName}_${a.category}`;
      if (!map.has(key)) {
        map.set(key, {
          ...a,
          propertyId: property.id,
          lat: Number(a.lat),
          lng: Number(a.lng),
          distanceMeters: dist,
          walkingTimeMinutes: Math.max(1, Math.round(dist / 75)),
          drivingTimeMinutes: Math.max(1, Math.round(dist / 350))
        });
      }
    };

    // 1. Curated Google-Maps-verified real POIs within 0m - 2km
    curatedRealAmenities.forEach(addCandidate);

    // 2. Database items within 0m - 2km (automatically excludes outdated >2km seeds)
    dbAmenities.forEach(addCandidate);

    // 3. Live OpenStreetMap items within 0m - 2km
    osmAmenities.forEach(addCandidate);

    const items = Array.from(map.values());
    // Sort strictly closest first (0m -> 2000m)
    items.sort((a, b) => a.distanceMeters - b.distanceMeters);
    return items;
  }, [curatedRealAmenities, dbAmenities, osmAmenities, hasValidCoords, propCoords.lat, propCoords.lng, property.id]);

  useEffect(() => {
    if (onAmenitiesLoaded) {
      onAmenitiesLoaded(verifiedAmenities);
    }
  }, [verifiedAmenities, onAmenitiesLoaded]);

  // Filtered by category and search
  const filteredAmenities = useMemo(() => {
    return verifiedAmenities.filter(item => {
      const matchCat = selectedCategory === 'all' || item.category === selectedCategory;
      const q = searchQuery.trim().toLowerCase();
      const matchSearch =
        q === '' ||
        item.name.toLowerCase().includes(q) ||
        (item.description && item.description.toLowerCase().includes(q)) ||
        (item.address && item.address.toLowerCase().includes(q));
      return matchCat && matchSearch;
    });
  }, [verifiedAmenities, selectedCategory, searchQuery]);

  const getCategoryIcon = (category: string) => {
    switch (category) {
      case 'transit':
        return <Train size={13} className="text-blue-600" />;
      case 'education':
        return <GraduationCap size={13} className="text-purple-600" />;
      case 'healthcare':
        return <Hospital size={13} className="text-rose-600" />;
      case 'shopping':
        return <ShoppingBag size={13} className="text-amber-600" />;
      case 'dining':
        return <Coffee size={13} className="text-orange-600" />;
      case 'worship':
        return <Moon size={13} className="text-emerald-600" />;
      default:
        return <MapPin size={13} className="text-[#2E6F40]" />;
    }
  };

  const getCategoryBadgeClass = (category: string) => {
    switch (category) {
      case 'transit':
        return 'bg-blue-50 text-blue-700 border-blue-200';
      case 'education':
        return 'bg-purple-50 text-purple-700 border-purple-200';
      case 'healthcare':
        return 'bg-rose-50 text-rose-700 border-rose-200';
      case 'shopping':
        return 'bg-amber-50 text-amber-700 border-amber-200';
      case 'dining':
        return 'bg-orange-50 text-orange-700 border-orange-200';
      case 'worship':
        return 'bg-emerald-50 text-emerald-700 border-emerald-200';
      default:
        return 'bg-slate-50 text-slate-700 border-slate-200';
    }
  };

  if (!hasValidCoords) {
    return (
      <div className="bg-white border border-[#E2E8F0] p-6 rounded-[24px] shadow-xs text-left space-y-3">
        <div className="flex items-center gap-2 text-amber-600 border-b border-[#F1F5F9] pb-3">
          <AlertCircle size={18} />
          <h4 className="text-xs font-bold uppercase tracking-wider">Koordinat Properti Belum Ditetapkan</h4>
        </div>
        <p className="text-xs text-slate-500 leading-relaxed">
          Titik koordinat GPS untuk <strong>{property.name}</strong> belum dikonfigurasi di database.
          Jarak fasilitas terdekat hanya dihitung secara presisi dan autentik jika titik lokasi kosan telah ditentukan.
        </p>
        <div className="pt-2">
          <a
            href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(property.address || property.name)}`}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1.5 text-xs font-bold text-[#2E6F40] bg-[#EEF7F0] hover:bg-[#d8ebd8] border border-[#2E6F40]/20 px-3 py-1.5 rounded-xl transition"
          >
            <span>Cari Alamat di Google Maps</span>
            <ExternalLink size={12} />
          </a>
        </div>
      </div>
    );
  }

  return (
    <div className="bg-white border border-[#E2E8F0] p-5 sm:p-6 rounded-[24px] space-y-3.5 shadow-xs text-left">
      {/* Header */}
      <div className="flex flex-wrap justify-between items-start gap-2 border-b border-[#F1F5F9] pb-3">
        <div>
          <div className="text-xs text-[#2E6F40] font-black uppercase tracking-wider flex items-center gap-1.5">
            <Navigation size={13} className="text-[#2E6F40]" />
            <span>Fasilitas Umum Terdekat (Radius 0m – 2 km)</span>
          </div>
          <p className="text-[10px] text-slate-500 mt-0.5">
            Jarak riil Google Maps dari {property.name} ({propCoords.lat.toFixed(6)}, {propCoords.lng.toFixed(6)})
          </p>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <span className="text-[10px] font-bold px-2.5 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200/60 font-mono">
            {verifiedAmenities.length} Lokasi (≤ 2 km)
          </span>
          {isLoading && <RotateCw size={12} className="text-[#2E6F40] animate-spin" />}
        </div>
      </div>

      {/* Quick Search Input */}
      <div className="relative">
        <Search size={13} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
        <input
          type="text"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder="Cari kafe, pasar, puskesmas, klinik, RS, kampus, halte..."
          className="w-full pl-8 pr-7 py-1.5 rounded-xl bg-slate-50 border border-slate-200 text-[11px] focus:bg-white focus:outline-none focus:border-[#2E6F40] transition-all font-medium text-slate-800"
        />
        {searchQuery && (
          <button
            type="button"
            onClick={() => setSearchQuery('')}
            className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 text-xs font-bold cursor-pointer"
          >
            ✕
          </button>
        )}
      </div>

      {/* Category Filter Chips */}
      <div className="flex items-center gap-1.5 overflow-x-auto pb-1 no-scrollbar text-[10px]">
        <button
          type="button"
          onClick={() => setSelectedCategory('all')}
          className={`px-2.5 py-1 rounded-lg font-bold transition shrink-0 cursor-pointer ${
            selectedCategory === 'all'
              ? 'bg-[#2E6F40] text-white shadow-xs'
              : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
          }`}
        >
          Semua ({verifiedAmenities.length})
        </button>
        {AMENITY_CATEGORIES.map(cat => {
          const count = verifiedAmenities.filter(a => a.category === cat.id).length;
          if (count === 0) return null;
          return (
            <button
              key={cat.id}
              type="button"
              onClick={() => setSelectedCategory(cat.id)}
              className={`px-2.5 py-1 rounded-lg font-bold transition shrink-0 cursor-pointer flex items-center gap-1 ${
                selectedCategory === cat.id
                  ? 'bg-[#2E6F40] text-white shadow-xs'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
              }`}
            >
              <span>{cat.labelId}</span>
              <span className="opacity-75 font-mono text-[9px]">({count})</span>
            </button>
          );
        })}
      </div>

      {/* List of Verified Facilities (0m - 2km) */}
      <div className="space-y-2 max-h-[380px] overflow-y-auto pr-1">
        {filteredAmenities.length === 0 ? (
          <div className="py-6 text-center space-y-1 text-slate-400">
            <p className="text-xs font-bold text-slate-600">Tidak ada fasilitas yang cocok dalam radius 0m – 2 km</p>
            <p className="text-[10px]">Coba pilih kategori lain atau hapus kata kunci pencarian.</p>
          </div>
        ) : (
          filteredAmenities.map((amenity) => {
            const isSelected = selectedAmenityId === amenity.id;
            const distLabel =
              amenity.distanceMeters < 1000
                ? `${amenity.distanceMeters} m`
                : `${(amenity.distanceMeters / 1000).toFixed(2)} km`;

            return (
              <div
                key={amenity.id}
                onClick={() => onSelectAmenity?.(amenity)}
                className={`p-2.5 rounded-xl border transition text-left flex justify-between items-start gap-2.5 cursor-pointer ${
                  isSelected
                    ? 'bg-emerald-50/70 border-[#2E6F40] ring-1 ring-[#2E6F40]/30 shadow-2xs'
                    : 'bg-slate-50/60 border-slate-100 hover:bg-white hover:border-[#2E6F40]/40'
                }`}
              >
                <div className="flex items-start gap-2 min-w-0">
                  <div className="w-7 h-7 rounded-lg bg-white border border-slate-200 flex items-center justify-center shrink-0 mt-0.5 shadow-2xs">
                    {getCategoryIcon(amenity.category)}
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="text-xs font-bold text-slate-900 leading-snug">
                        {amenity.name}
                      </span>
                      <span
                        className={`text-[9px] font-bold px-1.5 py-0.2 rounded border ${getCategoryBadgeClass(
                          amenity.category
                        )}`}
                      >
                        {AMENITY_CATEGORIES.find(c => c.id === amenity.category)?.labelId || amenity.category}
                      </span>
                    </div>

                    {amenity.description && (
                      <p className="text-[10px] text-slate-600 mt-0.5 leading-snug">
                        {amenity.description}
                      </p>
                    )}

                    <div className="flex items-center gap-3 text-[10px] text-slate-500 mt-1 font-medium">
                      <span>🚶 ~{amenity.walkingTimeMinutes} mnt jalan kaki</span>
                      <span>🛵 ~{amenity.drivingTimeMinutes || 1} mnt motor</span>
                    </div>

                    {amenity.address && (
                      <p className="text-[10px] text-slate-400 truncate mt-0.5">
                        📍 {amenity.address}
                      </p>
                    )}
                  </div>
                </div>

                <div className="text-right shrink-0 flex flex-col items-end gap-1">
                  <span className="font-mono font-black text-xs text-[#2E6F40] bg-emerald-50 border border-emerald-200/60 px-2 py-0.5 rounded-md">
                    {distLabel}
                  </span>
                  <div className="flex items-center gap-1.5 mt-0.5">
                    <a
                      href={getGoogleMapsSearchUrl(amenity.lat, amenity.lng)}
                      target="_blank"
                      rel="noreferrer"
                      onClick={(e) => e.stopPropagation()}
                      className="text-[10px] font-bold text-slate-500 hover:text-[#2E6F40] hover:underline"
                      title="Lihat titik lokasi di Google Maps"
                    >
                      Maps
                    </a>
                    <span className="text-slate-300">•</span>
                    <a
                      href={getGoogleMapsDirectionsUrl(amenity.lat, amenity.lng, propCoords.lat, propCoords.lng)}
                      target="_blank"
                      rel="noreferrer"
                      onClick={(e) => e.stopPropagation()}
                      className="text-[10px] font-bold text-[#2E6F40] hover:text-[#1e4b2a] flex items-center gap-0.5 hover:underline"
                      title="Buka rute navigasi dari kosan ke tempat ini di Google Maps"
                    >
                      <span>Rute</span>
                      <ExternalLink size={10} />
                    </a>
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Footer Navigation link to interactive map */}
      {onOpenFullMap && (
        <div className="pt-2 border-t border-[#F1F5F9] flex justify-between items-center text-xs">
          <span className="text-[11px] text-slate-400">
            Klik lokasi untuk melihat titik di peta samping
          </span>
          <button
            type="button"
            onClick={onOpenFullMap}
            className="font-extrabold text-[#2E6F40] hover:text-[#1e4b2a] flex items-center gap-1 cursor-pointer transition hover:underline"
          >
            <Compass size={13} />
            <span>Buka Peta Interaktif Lengkap ↗</span>
          </button>
        </div>
      )}
    </div>
  );
};
