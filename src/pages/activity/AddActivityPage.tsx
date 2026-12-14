// src/pages/activity/AddActivityPage.tsx
import React, { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { supabase } from '../../lib/supabaseClient';
import { AuthContext } from '../../context/AuthContext';
import { uploadToStorage } from '../../lib/facultyHelpers';
import { sanitizeErrorMessage, sanitizeText } from '../../lib/security';
import { AcademicLevel, BranchRow, fetchBranchesSafe } from '../../lib/adminHelpers';
import { mutateWithOptionalScope } from '../../lib/hodHelpers';
import { BranchSelect, CourseTypeSelect } from '../../components/common/BranchSubjectSelect';
import PageHeader from '../../components/ui/PageHeader';

const AddActivityPage: React.FC = () => {
  const { role, user } = React.useContext(AuthContext);
  const navigate = useNavigate();

  const [branches, setBranches] = useState<BranchRow[]>([]);
  const [targetLevel, setTargetLevel] = useState<'ALL' | AcademicLevel>('ALL');
  const [targetBranchId, setTargetBranchId] = useState('');
  const [title, setTitle] = useState('');
  const [speakerName, setSpeakerName] = useState('');
  const [eventDate, setEventDate] = useState('');
  const [eventTime, setEventTime] = useState('');
  const [guestDetails, setGuestDetails] = useState('');
  const [photos, setPhotos] = useState<File[]>([]);

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (role !== 'ACTIVITY_COORDINATOR') return;
    fetchBranchesSafe().then((res) => setBranches(res.data));
  }, [role]);

  if (role !== 'ACTIVITY_COORDINATOR') {
    return <p className="alert-error">Access denied.</p>;
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setError(null);

    if (!title.trim() || !speakerName.trim() || !eventDate || !eventTime) {
      setError('Title, Speaker Name, Event Date, and Event Time are required.');
      return;
    }

    setSaving(true);
    const uploadedPaths: string[] = [];
    try {
      for (const photo of photos) {
        const path = await uploadToStorage('activity-photos', photo);
        uploadedPaths.push(path);
      }

      const selectedBranch = branches.find((b) => b.id === targetBranchId) ?? null;
      const resolvedLevel: AcademicLevel | null =
        selectedBranch?.academic_level ?? (targetLevel === 'ALL' ? null : targetLevel);

      const { error: insErr } = await mutateWithOptionalScope(
        {
          title: sanitizeText(title, 150),
          speaker_name: sanitizeText(speakerName, 120),
          activity_date: eventDate,
          event_time: eventTime,
          target_branch: selectedBranch?.branch_name ?? null,
          guest_details: sanitizeText(guestDetails, 2000) || null,
          photo_urls: uploadedPaths,
          created_by: user?.id ?? null,
        },
        { branchId: selectedBranch?.id ?? null, academicLevel: resolvedLevel },
        async (payload) => await supabase.from('activities').insert(payload)
      );

      if (insErr) throw insErr;

      navigate('/activity-coordinator/activities');
    } catch (err: any) {
      if (uploadedPaths.length > 0) {
        await supabase.storage.from('e-institute-files').remove(uploadedPaths).catch(() => {});
      }
      setError(sanitizeErrorMessage(err, 'Failed to save activity.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6 max-w-2xl">
      <PageHeader
        title="Add Activity / Event"
        subtitle="Publish campus events, guest details, and event photos."
        backTo="/activity-coordinator"
        backLabel="Back to Dashboard"
      />

      {error && <p role="alert" className="alert-error">{error}</p>}

      <form onSubmit={handleSubmit} className="space-y-4 card-fintech">
        <div>
          <label htmlFor="act-title" className="form-label">Activity / Event Title *</label>
          <input
            id="act-title"
            type="text"
            required
            placeholder="e.g. Industry Workshop on Cloud Computing"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            className="w-full"
          />
        </div>

        <div>
          <label htmlFor="act-speaker" className="form-label">Speaker Name *</label>
          <input
            id="act-speaker"
            type="text"
            required
            placeholder="e.g. Mr. Rajesh Verma"
            value={speakerName}
            onChange={(e) => setSpeakerName(e.target.value)}
            className="w-full"
          />
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="act-date" className="form-label">Event Date *</label>
            <input
              id="act-date"
              type="date"
              required
              value={eventDate}
              onChange={(e) => setEventDate(e.target.value)}
              className="w-full"
            />
          </div>
          <div>
            <label htmlFor="act-time" className="form-label">Event Time *</label>
            <input
              id="act-time"
              type="time"
              required
              value={eventTime}
              onChange={(e) => setEventTime(e.target.value)}
              className="w-full"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="act-level" className="form-label">Target Course Type (Optional)</label>
            <CourseTypeSelect
              id="act-level"
              mode="filter"
              value={targetLevel}
              onChange={(lvl) => {
                setTargetLevel((lvl || 'ALL') as 'ALL' | AcademicLevel);
                setTargetBranchId('');
              }}
            />
          </div>
          <div>
            <label htmlFor="act-branch" className="form-label">Target Branch (Optional)</label>
            <BranchSelect
              id="act-branch"
              mode="filter"
              valueKey="id"
              value={targetBranchId}
              onChange={(id) => setTargetBranchId(id)}
              branches={branches}
              academicLevel={targetLevel}
              placeholder="All Branches (Campus-wide)"
            />
          </div>
        </div>

        <div>
          <label htmlFor="act-guests" className="form-label">Guest Details</label>
          <textarea
            id="act-guests"
            rows={3}
            placeholder="Designation, organization, or keynote notes"
            value={guestDetails}
            onChange={(e) => setGuestDetails(e.target.value)}
            className="w-full"
          />
        </div>

        <div>
          <label htmlFor="act-photos" className="form-label">Upload Event Photos</label>
          <input
            id="act-photos"
            type="file"
            accept="image/*"
            multiple
            onChange={(e) => setPhotos(Array.from(e.target.files ?? []))}
            className="block w-full"
          />
          {photos.length > 0 && (
            <p className="mt-1 text-xs text-[#64748B] dark:text-[#B8C7E8]">
              {photos.length} photo{photos.length === 1 ? '' : 's'} selected
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-3 pt-1">
          <button
            type="submit"
            disabled={saving}
            className="btn-fintech disabled:opacity-50"
          >
            {saving ? 'Saving...' : 'Save Activity / Event'}
          </button>
          <Link to="/activity-coordinator/activities" className="btn-fintech-secondary">
            Cancel
          </Link>
        </div>
      </form>
    </div>
  );
};

export default AddActivityPage;
