// src/pages/admin/AdminMasterTimetablePage.tsx
import React from 'react';
import { AuthContext } from '../../context/AuthContext';
import MasterTimetablePanel from '../../components/timetable/MasterTimetablePanel';

const AdminMasterTimetablePage: React.FC = () => {
  const { role } = React.useContext(AuthContext);
  if (role !== 'ADMIN') return <p className="alert-error">Access denied. Administrators only.</p>;
  return <MasterTimetablePanel mode="ADMIN" />;
};

export default AdminMasterTimetablePage;
