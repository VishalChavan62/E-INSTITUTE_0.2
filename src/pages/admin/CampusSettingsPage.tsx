// src/pages/admin/CampusSettingsPage.tsx
import React, { useEffect, useRef, useState } from 'react';
import { Crosshair, Save } from 'lucide-react';
import { supabase } from '../../lib/supabaseClient';
import { AuthContext } from '../../context/AuthContext';
import { getCurrentPosition, invalidateGeofenceCache } from '../../lib/geofence';
import { sanitizeErrorMessage, sanitizeText } from '../../lib/security';
import { invalidateInstituteNameCache, isMissingColumnError } from '../../lib/adminHelpers';
import { mutateWithOptionalFields } from '../../lib/subjectHelpers';
import PageHeader from '../../components/ui/PageHeader';
import { LoadingSkeleton } from '../../components/ui/FeedbackStates';

const CampusSettingsPage: React.FC = () => {
  const { role } = React.useContext(AuthContext);
  const [settingId, setSettingId] = useState<string | null>(null);
  const [campusName, setCampusName] = useState('E-Institute Campus');
  const [latitude, setLatitude] = useState('');
  const [longitude, setLongitude] = useState('');
  const [radiusMeters, setRadiusMeters] = useState('200');
  const [attendanceThreshold, setAttendanceThreshold] = useState('75');
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [locating, setLocating] = useState(false);
  const [saving, setSaving] = useState(false);
  const saveLockRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  useEffect(() => {
    if (role !== 'ADMIN') return;
    let cancelled = false;
    const loadSettings = async () => {
      setLoading(true);
      setLoadFailed(false);
      setError(null);
      let res: { data: any; error: any } = await supabase
        .from('campus_settings')
        .select('id,campus_name,latitude,longitude,radius_meters,attendance_threshold')
        .limit(1)
        .maybeSingle();

      if (res.error && isMissingColumnError(res.error)) {
        res = await supabase
          .from('campus_settings')
          .select('id,campus_name,latitude,longitude,radius_meters')
          .limit(1)
          .maybeSingle();
      }
      if (cancelled) return;

      if (res.error) {
        setLoadFailed(true);
        setError(sanitizeErrorMessage(res.error, 'Unable to load campus settings.'));
      } else if (res.data) {
        setSettingId(res.data.id);
        setCampusName(res.data.campus_name);
        setLatitude(String(res.data.latitude));
        setLongitude(String(res.data.longitude));
        setRadiusMeters(String(res.data.radius_meters));
        if (typeof res.data.attendance_threshold === 'number') {
          setAttendanceThreshold(String(res.data.attendance_threshold));
        }
      }
      setLoading(false);
    };
    loadSettings();
    return () => {
      cancelled = true;
    };
  }, [role]);

  const handleUseCurrentLocation = async () => {
    setError(null);
    setSuccess(null);
    setLocating(true);
    try {
      const pos = await getCurrentPosition();
      setLatitude(String(pos.lat));
      setLongitude(String(pos.lng));
    } catch (err: any) {
      setError(sanitizeErrorMessage(err, 'Unable to read current GPS coordinates.'));
    } finally {
      setLocating(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saveLockRef.current || saving || loadFailed) return;
    setError(null);
    setSuccess(null);

    const cleanCampusName = sanitizeText(campusName, 120);
    if (!cleanCampusName) {
      setError('Campus name is required.');
      return;
    }

    const lat = Number(latitude);
    const lng = Number(longitude);
    const rad = Number(radiusMeters);
    const threshold = Number(attendanceThreshold);
    if (!Number.isFinite(lat) || lat < -90 || lat > 90) {
      setError('Latitude must be a valid coordinate between -90 and 90.');
      return;
    }
    if (!Number.isFinite(lng) || lng < -180 || lng > 180) {
      setError('Longitude must be a valid coordinate between -180 and 180.');
      return;
    }
    if (!Number.isFinite(rad) || rad < 10 || rad > 50000) {
      setError('Allowed radius must be between 10 and 50,000 meters.');
      return;
    }
    if (!Number.isFinite(threshold) || threshold < 1 || threshold > 100) {
      setError('Minimum attendance threshold must be between 1% and 100%.');
      return;
    }

    saveLockRef.current = true;
    setSaving(true);
    try {
      const basePayload = {
        campus_name: cleanCampusName,
        latitude: lat,
        longitude: lng,
        radius_meters: Math.round(rad),
        updated_at: new Date().toISOString(),
      };

      const { data, error: saveErr, droppedOptionalFields } = await mutateWithOptionalFields(
        basePayload,
        { attendance_threshold: Number(threshold.toFixed(2)) },
        async (finalPayload) =>
          settingId
            ? await supabase.from('campus_settings').update(finalPayload).eq('id', settingId).select('id').single()
            : await supabase.from('campus_settings').insert(finalPayload).select('id').single()
      ) as { data: any; error: any; droppedOptionalFields?: string[] };

      if (saveErr) {
        setError(sanitizeErrorMessage(saveErr, 'Unable to save campus geofence settings.'));
        return;
      }
      if (data?.id) setSettingId(data.id);
      invalidateInstituteNameCache();
      invalidateGeofenceCache();
      setSuccess(
        droppedOptionalFields?.includes('attendance_threshold')
          ? 'Campus geofence settings saved, but attendance threshold column is missing (apply Migration 014).'
          : 'Campus geofence settings saved.'
      );
    } finally {
      saveLockRef.current = false;
      setSaving(false);
    }
  };

  if (role !== 'ADMIN') return <p role="alert" className="alert-error">Access denied.</p>;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Campus Settings (Geofencing)"
        backTo="/admin"
      />

      {error && <div role="alert" className="alert-error max-w-lg">{error}</div>}
      {success && <div role="status" className="alert-success max-w-lg">{success}</div>}

      {loading ? (
        <div className="max-w-lg">
          <LoadingSkeleton rows={4} />
        </div>
      ) : loadFailed ? null : (
        <form onSubmit={handleSave} className="card-fintech max-w-lg space-y-4">
          <div>
            <label htmlFor="campus-name" className="form-label">
              Campus Name <span className="text-rose-600 dark:text-rose-400" aria-hidden="true">*</span>
            </label>
            <input
              id="campus-name"
              required
              maxLength={120}
              placeholder="e.g. Main Institute Campus"
              value={campusName}
              onChange={(e) => setCampusName(e.target.value)}
              className="w-full"
            />
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="campus-lat" className="form-label">
                Latitude <span className="text-rose-600 dark:text-rose-400" aria-hidden="true">*</span>
              </label>
              <input
                id="campus-lat"
                type="number"
                step="any"
                min={-90}
                max={90}
                required
                placeholder="e.g. 19.0760"
                value={latitude}
                onChange={(e) => setLatitude(e.target.value)}
                className="w-full"
              />
            </div>
            <div>
              <label htmlFor="campus-lng" className="form-label">
                Longitude <span className="text-rose-600 dark:text-rose-400" aria-hidden="true">*</span>
              </label>
              <input
                id="campus-lng"
                type="number"
                step="any"
                min={-180}
                max={180}
                required
                placeholder="e.g. 72.8777"
                value={longitude}
                onChange={(e) => setLongitude(e.target.value)}
                className="w-full"
              />
            </div>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="campus-radius" className="form-label">
                Allowed Radius (meters) <span className="text-rose-600 dark:text-rose-400" aria-hidden="true">*</span>
              </label>
              <input
                id="campus-radius"
                type="number"
                min={10}
                max={50000}
                step={1}
                required
                placeholder="200"
                value={radiusMeters}
                onChange={(e) => setRadiusMeters(e.target.value)}
                className="w-full"
              />
            </div>
            <div>
              <label htmlFor="campus-threshold" className="form-label">
                Attendance Threshold (%) <span className="text-rose-600 dark:text-rose-400" aria-hidden="true">*</span>
              </label>
              <input
                id="campus-threshold"
                type="number"
                min={1}
                max={100}
                step="0.5"
                required
                placeholder="75"
                value={attendanceThreshold}
                onChange={(e) => setAttendanceThreshold(e.target.value)}
                className="w-full"
              />
            </div>
          </div>
          <div className="flex flex-wrap gap-2.5 pt-2">
            <button
              type="button"
              disabled={locating || saving}
              onClick={handleUseCurrentLocation}
              className="btn-fintech-secondary text-xs sm:text-sm"
            >
              <Crosshair className={`h-4 w-4 ${locating ? 'animate-spin' : ''}`} aria-hidden="true" />
              <span>{locating ? 'Detecting GPS…' : 'Use Current GPS Location'}</span>
            </button>
            <button type="submit" disabled={saving || locating} className="btn-fintech text-xs sm:text-sm">
              <Save className="h-4 w-4" aria-hidden="true" />
              <span>{saving ? 'Saving…' : 'Save Campus Settings'}</span>
            </button>
          </div>
        </form>
      )}
    </div>
  );
};

export default CampusSettingsPage;
