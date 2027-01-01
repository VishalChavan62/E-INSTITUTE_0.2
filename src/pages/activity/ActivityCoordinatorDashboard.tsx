// src/pages/activity/ActivityCoordinatorDashboard.tsx
import React from 'react';
import { Info } from 'lucide-react';
import { AuthContext } from '../../context/AuthContext';
import PageHeader from '../../components/ui/PageHeader';

const ActivityCoordinatorDashboard: React.FC = () => {
  const { role } = React.useContext(AuthContext);

  if (role !== 'ACTIVITY_COORDINATOR') {
    return <p className="alert-error">Access denied. Activity Coordinators only.</p>;
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Activity Coordinator Portal"
        subtitle="Your account and role remain active."
      />

      <div className="card-fintech max-w-2xl space-y-3 p-6">
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[#2563EB]/25 bg-[#EFF6FF] text-[#1D4ED8] dark:border-[#00E5FF]/30 dark:bg-[#172554] dark:text-[#00E5FF]">
            <Info className="h-5 w-5" aria-hidden="true" />
          </div>
          <div className="space-y-1">
            <h2 className="text-base font-bold text-[#0B132B] dark:text-[#F4F7FF]">
              Event Management Moved to HOD
            </h2>
            <p className="text-sm text-[#475569] dark:text-[#B8C7E8]">
              Event creation, publishing, attendance verification, and feedback management are now managed exclusively by the authorized Head of Department (HOD). No modules are currently assigned to this account.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
};

export default ActivityCoordinatorDashboard;
