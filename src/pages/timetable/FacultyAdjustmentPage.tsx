// src/pages/timetable/FacultyAdjustmentPage.tsx
import React from 'react';
import { AuthContext } from '../../context/AuthContext';
import AdjustmentReportPanel from '../../components/timetable/AdjustmentReportPanel';

/**
 * Decision #4: Faculty adjustments are strictly Faculty-only for create/accept/reject/cancel.
 * TTC retains read-only monitoring and reporting access.
 */
const FacultyAdjustmentPage: React.FC = () => {
  const { role } = React.useContext(AuthContext);
  if (role !== 'TIME_TABLE_COORDINATOR') return <p className="alert-error">Access denied.</p>;
  return <AdjustmentReportPanel mode="TTC" />;
};

export default FacultyAdjustmentPage;
