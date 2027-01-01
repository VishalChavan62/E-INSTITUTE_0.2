import React from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { AuthContext } from '../context/AuthContext';
import { useFeedback } from '../context/FeedbackContext';
import BrandLogo from '../components/common/BrandLogo';

const Dashboard: React.FC = () => {
  const navigate = useNavigate();
  const { role, loading, signOutSecurely } = React.useContext(AuthContext);
  const { confirm } = useFeedback();

  if (loading) {
    return (
      <div className="flex min-h-[50vh] flex-col items-center justify-center space-y-4">
        <BrandLogo size="md" />
        <div className="h-9 w-9 animate-spin rounded-full border-4 border-[#2563EB] border-t-transparent dark:border-[#00E5FF] dark:border-t-transparent" />
        <p className="text-sm font-medium text-[#475569] dark:text-[#B8C7E8]">Loading your workspace…</p>
      </div>
    );
  }

  if (role === 'ADMIN') return <Navigate replace to="/admin" />;
  if (role === 'HOD') return <Navigate replace to="/hod" />;
  if (role === 'FACULTY') return <Navigate replace to="/faculty" />;
  if (role === 'STUDENT') return <Navigate replace to="/student" />;
  if (role === 'LAB_ASSISTANT') return <Navigate replace to="/lab-assistant" />;
  if (role === 'ACTIVITY_COORDINATOR') return <Navigate replace to="/activity-coordinator" />;
  if (role === 'TIME_TABLE_COORDINATOR') return <Navigate replace to="/timetable-coordinator" />;

  const handleLogout = async () => {
    const ok = await confirm({
      title: 'Confirm Logout',
      message: 'Are you sure you want to logout?',
      confirmLabel: 'Yes, Logout',
      cancelLabel: 'Cancel',
      variant: 'danger',
    });
    if (!ok) return;
    await signOutSecurely();
    navigate('/login');
  };

  return (
    <div className="flex min-h-[calc(100dvh-9rem)] items-center justify-center px-2 py-6 sm:px-4">
      <div className="card-fintech max-w-md w-full text-center space-y-4 p-5 sm:p-8">
        <BrandLogo size="lg" className="mx-auto" />
        <h1 className="page-title">
          {role === 'PARENT' ? 'Parent Portal' : 'Institutional Portal'}
        </h1>
        <p className="page-subtitle">
          {role === 'PARENT'
            ? 'Parent Portal access is not active. Contact institute administration for student progress details.'
            : 'No role is assigned yet. Contact your administrator.'}
        </p>
        <button
          type="button"
          onClick={handleLogout}
          className="btn-danger text-sm"
        >
          Logout
        </button>
      </div>
    </div>
  );
};

export default Dashboard;
