import React from 'react';
import { RefreshCw, Terminal, AlertTriangle, CheckCircle2, Clock, RotateCcw } from 'lucide-react';
import { AgentTask } from '../types';

interface WorkerTelemetryModalProps {
  tasks: AgentTask[];
  onRefreshTasks: () => void;
  onRetryTask: (taskId: string) => void;
}

export const WorkerTelemetryModal: React.FC<WorkerTelemetryModalProps> = ({
  tasks,
  onRefreshTasks,
  onRetryTask,
}) => {
  const completedCount = tasks.filter((task) => task.status === 'completed').length;
  const failedCount = tasks.filter((task) => task.status === 'failed').length;
  const runningCount = tasks.filter((task) => task.status === 'running').length;
  const queuedCount = tasks.filter((task) => task.status === 'queued').length;

  return (
    <div className="space-y-6 animate-in fade-in duration-300">
      <div className="bg-slate-900 border border-slate-800 rounded-3xl p-6 sm:p-8 shadow-xl">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-6 border-b border-slate-800">
          <div>
            <div className="flex items-center gap-2 mb-1.5">
              <span className="text-xs font-bold px-2.5 py-0.5 rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/30">
                Durable PostgreSQL queue
              </span>
              <span className="text-xs text-slate-400">Independent worker execution</span>
            </div>
            <h1 className="text-2xl font-black text-white tracking-tight">
              Task Activity & Processing History
            </h1>
            <p className="text-xs text-slate-400 mt-1">
              Tasks are persisted in PostgreSQL. Workers claim leased jobs, heartbeat during execution, retry failures, and dead-letter exhausted tasks.
            </p>
          </div>

          <button
            onClick={onRefreshTasks}
            className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-bold flex items-center gap-1.5 transition-colors self-start sm:self-auto"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>Refresh Tasks</span>
          </button>
        </div>

        <div className="mt-6 grid grid-cols-2 lg:grid-cols-5 gap-4">
          <div className="bg-slate-950 p-4 rounded-2xl border border-slate-800/80">
            <span className="text-xs font-bold text-slate-300">Stored Tasks</span>
            <div className="text-2xl font-black text-white mt-2">{tasks.length}</div>
            <span className="text-[11px] text-slate-400">Visible to this account</span>
          </div>
          <div className="bg-slate-950 p-4 rounded-2xl border border-slate-800/80">
            <span className="text-xs font-bold text-slate-300">Completed</span>
            <div className="text-2xl font-black text-emerald-400 mt-2">{completedCount}</div>
            <span className="text-[11px] text-slate-400">Persisted success states</span>
          </div>
          <div className="bg-slate-950 p-4 rounded-2xl border border-slate-800/80">
            <span className="text-xs font-bold text-slate-300">Failed</span>
            <div className="text-2xl font-black text-rose-400 mt-2">{failedCount}</div>
            <span className="text-[11px] text-slate-400">Persisted failure states</span>
          </div>
          <div className="bg-slate-950 p-4 rounded-2xl border border-slate-800/80">
            <span className="text-xs font-bold text-slate-300">Running</span>
            <div className="text-2xl font-black text-amber-300 mt-2">{runningCount}</div>
            <span className="text-[11px] text-slate-400">Leased worker jobs</span>
          </div>
          <div className="bg-slate-950 p-4 rounded-2xl border border-slate-800/80">
            <span className="text-xs font-bold text-slate-300">Queued</span>
            <div className="text-2xl font-black text-sky-300 mt-2">{queuedCount}</div>
            <span className="text-[11px] text-slate-400">Waiting for a worker</span>
          </div>
        </div>

        <div className="mt-5 p-4 rounded-2xl bg-slate-800/70 border border-slate-700 flex items-start gap-3">
          <AlertTriangle className="h-5 w-5 text-amber-300 shrink-0 mt-0.5" />
          <div className="text-xs text-slate-300 leading-relaxed">
            <strong className="text-white">Operational note:</strong> the API and worker must share the same PostgreSQL database. Execution is at-least-once, not exactly-once; handlers use idempotent persistence to make crash recovery safer. This telemetry is operational visibility, not an uptime or completion-time SLA.
          </div>
        </div>
      </div>

      <div className="bg-slate-900 border border-slate-800 rounded-3xl p-6 sm:p-8 shadow-xl space-y-4">
        <h3 className="text-base font-bold text-white flex items-center gap-2">
          <Terminal className="h-4 w-4 text-indigo-400" />
          <span>Task Execution Records</span>
        </h3>

        {tasks.length === 0 ? (
          <div className="bg-slate-950 p-8 rounded-2xl border border-slate-800 text-center text-xs text-slate-400">
            No task records are available for this account yet.
          </div>
        ) : (
          <div className="space-y-4">
            {tasks.map((task) => {
              const statusColor = task.status === 'completed'
                ? 'text-emerald-300 bg-emerald-500/10 border-emerald-500/25'
                : task.status === 'failed'
                ? 'text-rose-300 bg-rose-500/10 border-rose-500/25'
                : 'text-amber-200 bg-amber-500/10 border-amber-500/25';
              const StatusIcon = task.status === 'completed'
                ? CheckCircle2
                : task.status === 'failed'
                ? AlertTriangle
                : Clock;

              return (
                <div key={task.taskId} className="bg-slate-950 rounded-2xl border border-slate-800 p-5 space-y-3">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2.5">
                      <StatusIcon className="h-4 w-4 text-slate-400" />
                      <span className="text-xs font-mono font-bold text-indigo-300">{task.taskId}</span>
                      <span className="text-[10px] px-2 py-0.5 rounded bg-slate-900 text-slate-300 uppercase font-mono">
                        {task.type}
                      </span>
                      <span className={'text-[10px] px-2 py-0.5 rounded border uppercase font-bold ' + statusColor}>
                        {task.status}
                      </span>
                    </div>

                    <span className="text-[11px] text-slate-400 font-mono">
                      Execution: <strong className="text-slate-300">{task.workerId}</strong> • {new Date(task.createdAt).toLocaleString()}
                    </span>
                  </div>

                  <div className="space-y-1.5">
                    <div className="flex justify-between text-xs text-slate-300 font-medium">
                      <span>{task.currentStage}</span>
                      <span className="text-indigo-400 font-mono">{task.progress}%</span>
                    </div>
                    <div className="w-full bg-slate-800 h-1.5 rounded-full overflow-hidden">
                      <div className="bg-indigo-500 h-full rounded-full" style={{ width: String(Math.max(0, Math.min(100, task.progress || 0))) + '%' }} />
                    </div>
                  </div>

                  {task.status === 'failed' && task.retryable && (
                    <div className="flex justify-end">
                      <button
                        onClick={() => onRetryTask(task.taskId)}
                        className="px-3 py-2 rounded-lg bg-indigo-500/15 hover:bg-indigo-500/25 border border-indigo-400/30 text-indigo-200 text-xs font-bold flex items-center gap-2"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        Replay task
                      </button>
                    </div>
                  )}

                  {task.error && (
                    <div className="text-xs text-rose-300 bg-rose-500/10 border border-rose-500/20 rounded-lg p-2">
                      {task.error}
                    </div>
                  )}

                  <div className="mt-3 bg-slate-900/90 rounded-xl p-3 border border-slate-800 font-mono text-[11px] space-y-1.5 max-h-40 overflow-y-auto">
                    {(task.logs || []).length === 0 ? (
                      <span className="text-slate-500">No task log entries recorded.</span>
                    ) : (
                      task.logs.map((log, i) => (
                        <div key={i} className="flex items-start gap-2 text-slate-300">
                          <span className="text-slate-500 shrink-0">
                            {new Date(log.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                          </span>
                          <span className={'shrink-0 ' + (log.level === 'success' ? 'text-emerald-400' : log.level === 'error' ? 'text-rose-400' : 'text-indigo-400')}>
                            [{log.stage}]
                          </span>
                          <span className="text-slate-300">{log.message}</span>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              );
            })
          }
          </div>
        )}
      </div>
    </div>
  );
};
