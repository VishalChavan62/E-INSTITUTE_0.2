// src/pages/hod/HodMasterTimetablePage.tsx
import React from 'react';
import { AuthContext } from '../../context/AuthContext';
import MasterTimetablePanel from '../../components/timetable/MasterTimetablePanel';

const HodMasterTimetablePage: React.FC = () => {
  const { role } = React.useContext(AuthContext);
  if (role !== 'HOD') return <p className="alert-error">Access denied. HOD only.</p>;
  return <MasterTimetablePanel mode="HOD" />;
};

export default HodMasterTimetablePage;
