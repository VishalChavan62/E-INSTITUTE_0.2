// src/pages/hod/HodAdjustmentsPage.tsx
import React, { useState } from 'react';
import HodAdjustmentsReadOnlyView from '../../components/hod/HodAdjustmentsReadOnlyView';
import AdjustmentReportPanel from '../../components/timetable/AdjustmentReportPanel';
import PracticalCompliancePanel from '../../components/hod/PracticalCompliancePanel';

type HodTab = 'ADJUSTMENTS' | 'REPORTS' | 'COMPLIANCE';

const HodAdjustmentsPage: React.FC = () => {
  const [tab, setTab] = useState<HodTab>('ADJUSTMENTS');

  return (
    <div className="space-y-4">
      <div role="tablist" aria-label="HOD adjustment and compliance views" className="no-print flex flex-wrap gap-2">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'ADJUSTMENTS'}
          onClick={() => setTab('ADJUSTMENTS')}
          className={`min-h-[40px] rounded-lg px-4 py-2 text-xs font-semibold transition ${
            tab === 'ADJUSTMENTS'
              ? 'bg-[#2563EB] text-white dark:bg-[#00E5FF] dark:text-[#0B122C]'
              : 'border border-[#CBD5E1] bg-white text-[#475569] hover:border-[#2563EB] hover:text-[#1D4ED8] dark:border-[#3B82F6]/25 dark:bg-[#111B40] dark:text-[#B8C7E8] dark:hover:border-[#00E5FF]'
          }`}
        >
          Adjustment Monitoring (Read-Only)
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'REPORTS'}
          onClick={() => setTab('REPORTS')}
          className={`min-h-[40px] rounded-lg px-4 py-2 text-xs font-semibold transition ${
            tab === 'REPORTS'
              ? 'bg-[#2563EB] text-white dark:bg-[#00E5FF] dark:text-[#0B122C]'
              : 'border border-[#CBD5E1] bg-white text-[#475569] hover:border-[#2563EB] hover:text-[#1D4ED8] dark:border-[#3B82F6]/25 dark:bg-[#111B40] dark:text-[#B8C7E8] dark:hover:border-[#00E5FF]'
          }`}
        >
          Adjustment Reports (PDF / Print)
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'COMPLIANCE'}
          onClick={() => setTab('COMPLIANCE')}
          className={`min-h-[40px] rounded-lg px-4 py-2 text-xs font-semibold transition ${
            tab === 'COMPLIANCE'
              ? 'bg-[#2563EB] text-white dark:bg-[#00E5FF] dark:text-[#0B122C]'
              : 'border border-[#CBD5E1] bg-white text-[#475569] hover:border-[#2563EB] hover:text-[#1D4ED8] dark:border-[#3B82F6]/25 dark:bg-[#111B40] dark:text-[#B8C7E8] dark:hover:border-[#00E5FF]'
          }`}
        >
          Practical Compliance &amp; Defaulters
        </button>
      </div>

      {tab === 'ADJUSTMENTS' ? (
        <HodAdjustmentsReadOnlyView />
      ) : tab === 'REPORTS' ? (
        <AdjustmentReportPanel mode="HOD" />
      ) : (
        <PracticalCompliancePanel />
      )}
    </div>
  );
};

export default HodAdjustmentsPage;
