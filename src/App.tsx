import React, { useState, useEffect } from 'react';
import { Header } from './components/Header';
import { ProfileHub } from './components/ProfileHub';
import { JobStudio } from './components/JobStudio';
import { ApplicationReviewer } from './components/ApplicationReviewer';
import { JobTracker } from './components/JobTracker';
import { WorkerTelemetryModal } from './components/WorkerTelemetryModal';
import { AuthModal } from './components/AuthModal';
import { UserSettingsModal } from './components/UserSettingsModal';
import { CopilotChatDrawer } from './components/CopilotChatDrawer';
import { PricingModal } from './components/PricingModal';
import { AtsScanModal } from './components/AtsScanModal';
import { DoodleBookingModal } from './components/DoodleBookingModal';
import { LandingPage } from './components/LandingPage';
import { 
  ProfileUrls, 
  CandidateAnalysis, 
  JobApplication, 
  UserAccount, 
  AgentTask, 
  PlatformType, 
  JobStatus,
  TabType
} from './types';
import { AlertCircle, CheckCircle2, Sparkles } from 'lucide-react';
import { apiFetch } from './utils/apiClient';


async function waitForBackgroundTask(
  taskId: string,
  onUpdate: (task: AgentTask) => void,
  timeoutMs: number = 10 * 60 * 1000
): Promise<AgentTask> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const response = await apiFetch(`/api/tasks/${encodeURIComponent(taskId)}`);
    const data = await response.json();
    if (!response.ok || !data.task) {
      throw new Error(data.error || 'Could not retrieve background task status.');
    }
    const task = data.task as AgentTask;
    onUpdate(task);
    if (task.status === 'completed') return task;
    if (task.status === 'failed') {
      throw new Error(task.error || 'Background task failed. Please retry.');
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error('This task is still processing in the background. You can check its status in Worker Telemetry.');
}

export default function App() {
  const [currentView, setCurrentView] = useState<'landing' | 'app'>(() => {
    if (typeof window !== 'undefined' && window.location.hash === '#app') {
      return 'app';
    }
    return 'landing';
  });
  const [activeTab, setActiveTab] = useState<TabType>('profile');
  const [currentUser, setCurrentUser] = useState<UserAccount | null>(null);
  const [isAuthModalOpen, setIsAuthModalOpen] = useState<boolean>(false);
  const [isSettingsModalOpen, setIsSettingsModalOpen] = useState<boolean>(false);
  const [isCopilotOpen, setIsCopilotOpen] = useState<boolean>(false);
  const [isPricingModalOpen, setIsPricingModalOpen] = useState<boolean>(false);
  const [isAtsScanModalOpen, setIsAtsScanModalOpen] = useState<boolean>(false);
  const [isDoodleModalOpen, setIsDoodleModalOpen] = useState<boolean>(false);
  const [studioInitialJob, setStudioInitialJob] = useState<{
    jobTitle: string;
    companyName: string;
    jobDescription: string;
    targetPlatform?: PlatformType;
  } | null>(null);
  
  // Candidate evidence starts empty. Never prefill another person's profile or analysis.
  const [urls, setUrls] = useState<ProfileUrls>({
    linkedin: '',
    github: '',
    leetcode: '',
    substack: '',
    twitter: '',
    portfolio: '',
    resumeText: '',
  });
  const [analysis, setAnalysis] = useState<CandidateAnalysis | null>(null);
  const [isAnalyzing, setIsAnalyzing] = useState<boolean>(false);
  const [activeTask, setActiveTask] = useState<AgentTask | null>(null);

  // Application Generation State
  const [isGenerating, setIsGenerating] = useState<boolean>(false);
  const [currentApplication, setCurrentApplication] = useState<JobApplication | null>(null);
  const [savedJobs, setSavedJobs] = useState<JobApplication[]>([]);
  const [telemetryTasks, setTelemetryTasks] = useState<AgentTask[]>([]);

  // Toast notifications
  const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' | 'info' } | null>(null);

  const showToast = (message: string, type: 'success' | 'error' | 'info' = 'info') => {
    setToast({ message, type });
    setTimeout(() => setToast(null), 3500);
  };

  // Initialize Auth via authoritative HttpOnly session cookie & fetch existing applications from database
  useEffect(() => {
    const initAuthAndData = async () => {
      try {
        const res = await apiFetch('/api/auth/me');
        if (res.ok) {
          const data = await res.json();
          if (data.user) {
            setCurrentUser(data.user);
          } else {
            setCurrentUser(null);
          }
        } else {
          setCurrentUser(null);
        }
      } catch (e) {
        console.warn('Failed to verify session cookie:', e);
        setCurrentUser(null);
      }

      await fetchSavedJobs();
      await fetchTelemetryTasks();
    };

    initAuthAndData();
  }, []);

  const fetchSavedJobs = async () => {
    try {
      const res = await apiFetch('/api/jobs');
      if (res.ok) {
        const data = await res.json();
        if (data.jobs && Array.isArray(data.jobs)) {
          setSavedJobs(data.jobs);
          if (data.jobs.length > 0 && !currentApplication) {
            setCurrentApplication(data.jobs[0]);
          }
        }
      }
    } catch (e) {
      console.warn('Could not load saved jobs from server:', e);
    }
  };

  const fetchTelemetryTasks = async () => {
    try {
      const res = await apiFetch('/api/tasks');
      if (res.ok) {
        const data = await res.json();
        if (data.tasks) {
          setTelemetryTasks(data.tasks);
        }
      }
    } catch (e) {
      console.warn('Could not load telemetry tasks:', e);
    }
  };

  const handleSwitchToApp = () => {
    setCurrentView('app');
    if (typeof window !== 'undefined') {
      window.location.hash = '#app';
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  const handleSwitchToLanding = () => {
    setCurrentView('landing');
    if (typeof window !== 'undefined') {
      window.location.hash = '';
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  const handleSelectPresetJob = (job: {
    jobTitle: string;
    companyName: string;
    jobDescription: string;
    targetPlatform: PlatformType;
  }) => {
    setStudioInitialJob(job);
    handleSwitchToApp();
    setActiveTab('studio');
    showToast(`Loaded "${job.jobTitle}" into Job Studio!`, 'success');
  };

  const handleAuthSuccess = (user: UserAccount) => {
    setCurrentUser(user);
    showToast(`Welcome, ${user.name}!`, 'success');
    fetchSavedJobs();
    handleSwitchToApp();
  };

  const handleLogout = async () => {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' });
    } catch (e) {
      console.warn('Logout request error:', e);
    }
    setCurrentUser(null);
    showToast('Logged out successfully.');
    setSavedJobs([]);
  };

  const handleUpdateProfile = async (updatedData: Partial<UserAccount>) => {
    const res = await apiFetch('/api/auth/profile', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(updatedData),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to update profile');

    if (data.user) {
      setCurrentUser(data.user);
    }
  };

  // 1. Trigger Multi-Platform Profile Analysis
  const handleRunAnalysis = async () => {
    setIsAnalyzing(true);
    try {
      const res = await apiFetch('/api/analyze-profiles', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ urls, userName: currentUser?.name }),
      });
      const data = await res.json();
      if (res.status !== 202 || !data.taskId) {
        throw new Error(data.error || 'Could not enqueue profile analysis.');
      }
      const task = await waitForBackgroundTask(data.taskId, (next) => {
        setActiveTask(next);
      });
      const analysis = task.result?.analysis;
      if (!analysis) throw new Error('The task completed without a candidate analysis result.');
      setAnalysis(analysis);
      showToast('Profile analysis completed successfully.', 'success');
      await fetchTelemetryTasks();
    } catch (err: any) {
      showToast(err.message || 'Error running profile analysis', 'error');
      await fetchTelemetryTasks();
    } finally {
      setIsAnalyzing(false);
    }
  };

  // 2. Generate Tailored Application Package
  const handleGeneratePackage = async (params: {
    jobTitle: string;
    companyName: string;
    targetPlatform: PlatformType;
    jobDescription: string;
    salaryExpectation?: string;
    noticePeriod?: string;
  }) => {
    setIsGenerating(true);
    try {
      const res = await apiFetch('/api/generate-application', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jobTitle: params.jobTitle,
          companyName: params.companyName,
          targetPlatform: params.targetPlatform,
          jobDescription: params.jobDescription,
          salaryExpectation: params.salaryExpectation,
          noticePeriod: params.noticePeriod,
          saveImmediately: true,
        }),
      });
      const data = await res.json();
      if (res.status !== 202 || !data.taskId) {
        throw new Error(data.error || 'Could not enqueue application generation.');
      }
      const task = await waitForBackgroundTask(data.taskId, setActiveTask);
      const result = task.result;
      if (result?.jobApplication) {
        setCurrentApplication(result.jobApplication);
        setActiveTab('review');
        showToast('Application package generated successfully.', 'success');
        await fetchSavedJobs();
      } else if (result?.applicationPackage) {
        setCurrentApplication(null);
        showToast('Application package generated. Review task details in Worker Telemetry.', 'success');
      } else {
        throw new Error('The task completed without an application package.');
      }
      await fetchTelemetryTasks();
    } catch (err: any) {
      showToast(err.message || 'Error generating application package', 'error');
      await fetchTelemetryTasks();
    } finally {
      setIsGenerating(false);
    }
  };

  const handleRetryTask = async (taskId: string) => {
    try {
      const response = await apiFetch(`/api/tasks/${encodeURIComponent(taskId)}/retry`, { method: 'POST' });
      const data = await response.json();
      if (response.status !== 202) throw new Error(data.error || 'Could not replay task.');
      showToast('Task added back to the processing queue.', 'success');
      await fetchTelemetryTasks();
    } catch (error: any) {
      showToast(error.message || 'Could not replay task.', 'error');
    }
  };

  // 3. Update Job Drafts & Application Package
  const handleUpdateJob = async (updatedJob: JobApplication) => {
    try {
      const res = await apiFetch(`/api/jobs/${updatedJob.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(updatedJob),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to update job');

      setCurrentApplication(updatedJob);
      setSavedJobs((prev) => prev.map((j) => (j.id === updatedJob.id ? updatedJob : j)));
      showToast('Application package updated successfully!', 'success');
    } catch (err: any) {
      showToast(err.message || 'Error updating job', 'error');
    }
  };

  // 4. Mark Job as Applied / Update Status
  const handleUpdateJobStatus = async (jobId: string, status: JobStatus, notes?: string) => {
    try {
      const res = await apiFetch(`/api/jobs/${jobId}/status`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status, notes }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to update job status');

      showToast(`Job status updated to ${status.toUpperCase()}!`, 'success');
      if (currentApplication && currentApplication.id === jobId) {
        setCurrentApplication({
          ...currentApplication,
          status,
          notes: notes !== undefined ? notes : currentApplication.notes,
        });
      }
      fetchSavedJobs();
    } catch (err: any) {
      showToast(err.message || 'Error updating status', 'error');
    }
  };

  // 5. Delete Job from Database
  const handleDeleteJob = async (jobId: string) => {
    try {
      const res = await apiFetch(`/api/jobs/${jobId}`, { method: 'DELETE' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to delete job');

      showToast('Application record removed.', 'info');
      if (currentApplication && currentApplication.id === jobId) {
        setCurrentApplication(null);
      }
      fetchSavedJobs();
    } catch (err: any) {
      showToast(err.message || 'Error deleting job', 'error');
    }
  };

  const handleAtsApplyDossier = (
    _resumeText: string,
    jobTitle: string,
    companyName: string,
    jobDescription: string
  ) => {
    setStudioInitialJob({
      jobTitle,
      companyName,
      jobDescription,
      targetPlatform: 'wellfound',
    });
    handleSwitchToApp();
    setActiveTab('studio');
    showToast(`Loaded "${jobTitle}" into Job Studio! Click Generate to synthesize.`, 'success');
  };

  return (
    <>
      {currentView === 'landing' ? (
        <LandingPage
          onLaunchApp={handleSwitchToApp}
          onOpenAuth={() => setIsAuthModalOpen(true)}
          onOpenAtsScan={() => setIsAtsScanModalOpen(true)}
          onOpenPricing={() => setIsPricingModalOpen(true)}
          onOpenDoodle={() => setIsDoodleModalOpen(true)}
          onSelectPresetJob={handleSelectPresetJob}
          currentUser={currentUser}
        />
      ) : (
        <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col selection:bg-indigo-500 selection:text-white font-sans">
          
          {/* Navigation Header */}
          <Header
            activeTab={activeTab}
            onSelectTab={setActiveTab}
            currentUser={currentUser}
            onOpenAuthModal={() => setIsAuthModalOpen(true)}
            onOpenSettings={() => setIsSettingsModalOpen(true)}
            onOpenCopilot={() => setIsCopilotOpen(true)}
            onOpenPricing={() => setIsPricingModalOpen(true)}
            onOpenAtsScan={() => setIsAtsScanModalOpen(true)}
            onLogout={handleLogout}
            savedJobsCount={savedJobs.length}
            hasAnalysis={!!analysis}
            hasPreparedPackage={!!currentApplication}
            onBackToLanding={handleSwitchToLanding}
          />

          {/* Main Content Area */}
          <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-8">
            
            {/* Profile Ingestion & Analysis Hub */}
            {activeTab === 'profile' && (
              <ProfileHub
                urls={urls}
                setUrls={setUrls}
                analysis={analysis}
                onRunAnalysis={handleRunAnalysis}
                isAnalyzing={isAnalyzing}
                activeTask={activeTask}
                onProceedToStudio={() => setActiveTab('studio')}
                userName={currentUser?.name || 'Candidate'}
              />
            )}

            {/* Application Studio */}
            {activeTab === 'studio' && (
              <JobStudio
                analysis={analysis}
                onGeneratePackage={handleGeneratePackage}
                isGenerating={isGenerating}
                activeTask={activeTask}
                onBackToProfile={() => setActiveTab('profile')}
                initialJob={studioInitialJob}
              />
            )}

            {/* Systematic Application Reviewer & Inspector */}
            {activeTab === 'review' && (
              <ApplicationReviewer
                currentJob={currentApplication}
                onUpdateJob={handleUpdateJob}
                onMarkAsApplied={(id) => handleUpdateJobStatus(id, 'applied')}
                onNavigateToTracker={() => setActiveTab('tracker')}
              />
            )}

            {/* Job Applications History & Tracker */}
            {activeTab === 'tracker' && (
              <JobTracker
                jobs={savedJobs}
                onSelectJob={(job) => {
                  setCurrentApplication(job);
                  setActiveTab('review');
                }}
                onUpdateStatus={handleUpdateJobStatus}
                onDeleteJob={handleDeleteJob}
                onCreateNewApplication={() => setActiveTab('studio')}
                onRefreshJobs={fetchSavedJobs}
                candidateName={currentUser?.name || analysis?.fullName || 'Candidate'}
              />
            )}

            {/* Async Pipeline Workers Telemetry */}
            {activeTab === 'telemetry' && (
              <WorkerTelemetryModal
                tasks={telemetryTasks}
                onRefreshTasks={fetchTelemetryTasks}
                onRetryTask={handleRetryTask}
              />
            )}

          </main>

          {/* Footer */}
          <footer className="border-t border-slate-900 bg-slate-950/80 py-8 mt-12 text-center text-xs text-slate-500">
            <div className="max-w-7xl mx-auto px-4 flex flex-col md:flex-row items-center justify-between gap-4">
              <div className="flex items-center gap-2">
                <span className="w-2 h-2 rounded-full bg-sky-400" />
                <span className="font-semibold text-slate-300">OmniApply AI Career Workspace</span>
                <span className="text-slate-600">|</span>
                <span className="text-slate-400">Product preview · v2.0</span>
              </div>

              <div className="flex items-center gap-4 text-xs">
                <button
                  onClick={handleSwitchToLanding}
                  className="text-slate-400 hover:text-white transition-colors cursor-pointer"
                >
                  Landing Overview
                </button>
                <span className="text-slate-700">•</span>
                <button
                  onClick={() => setIsAtsScanModalOpen(true)}
                  className="text-slate-400 hover:text-emerald-400 transition-colors cursor-pointer"
                >
                  Free ATS Scanner
                </button>
                <span className="text-slate-700">•</span>
                <button
                  onClick={() => setIsPricingModalOpen(true)}
                  className="text-slate-400 hover:text-indigo-400 transition-colors cursor-pointer"
                >
                  Pricing & Plans
                </button>
                <span className="text-slate-700">•</span>
                <button
                  onClick={() => setIsPricingModalOpen(true)}
                  className="text-slate-400 hover:text-amber-400 transition-colors cursor-pointer"
                >
                  Honest Pricing
                </button>
              </div>

              <div className="text-slate-500 text-[11px]">
                Prepare and review application materials for your target roles and platforms
              </div>
            </div>
          </footer>

        </div>
      )}

      {/* Auth & Verification Modal */}
      <AuthModal
        isOpen={isAuthModalOpen}
        onClose={() => setIsAuthModalOpen(false)}
        currentUser={currentUser}
        onAuthSuccess={handleAuthSuccess}
      />

      {/* User Settings, Security & Data Privacy Modal */}
      <UserSettingsModal
        isOpen={isSettingsModalOpen}
        onClose={() => setIsSettingsModalOpen(false)}
        currentUser={currentUser}
        onUpdateProfile={handleUpdateProfile}
        onLogout={handleLogout}
        onOpenPricing={() => setIsPricingModalOpen(true)}
      />

      {/* AI Copilot & Persistent Audit Trail Drawer */}
      <CopilotChatDrawer
        isOpen={isCopilotOpen}
        onClose={() => setIsCopilotOpen(false)}
        currentUser={currentUser}
        onShowToast={showToast}
        onOpenAuth={() => setIsAuthModalOpen(true)}
      />

      {/* Commercial Pricing & Tier Upgrade Modal */}
      <PricingModal
        isOpen={isPricingModalOpen}
        onClose={() => setIsPricingModalOpen(false)}
        currentUser={currentUser}
        onTierUpdated={(updatedUser) => {
          setCurrentUser(updatedUser);
          showToast(`Plan successfully updated to ${updatedUser.tier.toUpperCase()}!`, 'success');
        }}
        onOpenAuth={() => setIsAuthModalOpen(true)}
      />

      {/* Free Instant ATS Scorecard Lead Magnet Modal */}
      <AtsScanModal
        isOpen={isAtsScanModalOpen}
        onClose={() => setIsAtsScanModalOpen(false)}
        onApplyDossier={handleAtsApplyDossier}
      />

      {/* Doodle 1:1 Executive Advisory Modal */}
      <DoodleBookingModal
        isOpen={isDoodleModalOpen}
        onClose={() => setIsDoodleModalOpen(false)}
        candidateName={currentUser?.name || analysis?.fullName || 'Candidate'}
        roleTarget="Senior Software Engineer"
      />

      {/* Floating Toast Notification */}
      {toast && (
        <div className="fixed bottom-6 right-6 z-50 animate-in slide-in-from-bottom-5 duration-300">
          <div
            className={`px-4 py-3 rounded-2xl shadow-2xl flex items-center gap-3 border text-xs font-semibold backdrop-blur-md ${
              toast.type === 'success'
                ? 'bg-emerald-950/90 border-emerald-500/40 text-emerald-200'
                : toast.type === 'error'
                ? 'bg-rose-950/90 border-rose-500/40 text-rose-200'
                : 'bg-indigo-950/90 border-indigo-500/40 text-indigo-200'
            }`}
          >
            {toast.type === 'success' ? (
              <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
            ) : toast.type === 'error' ? (
              <AlertCircle className="h-4 w-4 text-rose-400 shrink-0" />
            ) : (
              <Sparkles className="h-4 w-4 text-indigo-400 shrink-0" />
            )}
            <span>{toast.message}</span>
          </div>
        </div>
      )}
    </>
  );
}
