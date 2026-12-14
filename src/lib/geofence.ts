// src/lib/geofence.ts
import { supabase } from './supabaseClient';
import { createTimedResource } from './referenceCache';

export interface GeofenceResult {
  allowed: boolean;
  distanceMeters?: number;
  radiusMeters?: number;
  lat?: number;
  lng?: number;
  reason?: string;
}

export const haversineDistanceMeters = (
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number => {
  const R = 6371000; // Earth radius in meters
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
};

export const getCurrentPosition = (): Promise<{ lat: number; lng: number }> => {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) {
      reject(new Error('Geolocation is not supported by this browser.'));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude }),
      (err) => reject(new Error(err.message || 'Location permission denied.')),
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 }
    );
  });
};

const geofenceConfigCache = createTimedResource<{
  campusLat: number | null;
  campusLng: number | null;
  radiusMeters: number;
  configured: boolean;
}>(60 * 1000);

export function invalidateGeofenceCache(): void {
  geofenceConfigCache.invalidate();
}

async function fetchCampusGeofenceCached() {
  return geofenceConfigCache.get(
    async () => {
      let campusLat: number | null = null;
      let campusLng: number | null = null;
      let radiusMeters = 200;

      const { data, error } = await supabase
        .from('campus_settings')
        .select('latitude,longitude,radius_meters')
        .limit(1)
        .maybeSingle();

      if (!error && data) {
        campusLat = data.latitude;
        campusLng = data.longitude;
        radiusMeters = data.radius_meters;
        return { campusLat, campusLng, radiusMeters, configured: campusLat !== null && campusLng !== null };
      }

      const envLat = Number(import.meta.env.VITE_CAMPUS_LAT);
      const envLng = Number(import.meta.env.VITE_CAMPUS_LNG);
      const envRad = Number(import.meta.env.VITE_CAMPUS_RADIUS_M);
      if (!Number.isNaN(envLat) && !Number.isNaN(envLng)) {
        campusLat = envLat;
        campusLng = envLng;
        if (!Number.isNaN(envRad) && envRad > 0) radiusMeters = envRad;
      }

      return { campusLat, campusLng, radiusMeters, configured: !error && campusLat !== null && campusLng !== null };
    },
    { shouldCache: (val) => val.configured }
  );
}

export const verifyCampusLocation = async (): Promise<GeofenceResult> => {
  try {
    const [config, pos] = await Promise.all([fetchCampusGeofenceCached(), getCurrentPosition()]);
    if (config.campusLat === null || config.campusLng === null) {
      return {
        allowed: false,
        reason: 'Campus geofence coordinates are not configured in campus_settings.',
      };
    }

    const { campusLat, campusLng, radiusMeters } = config;
    const { lat, lng } = pos;
    const distance = Math.round(haversineDistanceMeters(lat, lng, campusLat, campusLng));
    if (distance > radiusMeters) {
      return {
        allowed: false,
        distanceMeters: distance,
        radiusMeters,
        lat,
        lng,
        reason: `You are ${distance}m away from campus (allowed radius: ${radiusMeters}m). Attendance blocked outside campus.`,
      };
    }
    return {
      allowed: true,
      distanceMeters: distance,
      radiusMeters,
      lat,
      lng,
    };
  } catch (err: any) {
    return {
      allowed: false,
      reason: err?.message || 'Unable to verify your current location.',
    };
  }
};
