// src/pages/timetable/TimetableViewsPage.tsx
import React from 'react';
import { AuthContext } from '../../context/AuthContext';
import TimetableReportPanel from '../../components/timetable/TimetableReportPanel';

const TimetableViewsPage: React.FC = () => {
  const { role } = React.useContext(AuthContext);
  if (role !== 'TIME_TABLE_COORDINATOR') return <p className="alert-error">Access denied.</p>;
  return <TimetableReportPanel mode="TTC" />;
};

export default TimetableViewsPage;
