import {siteDay} from '../lib/siteDay.ts';
import React, { useMemo, useState } from 'react';
import {
  CheckCircle2,
  Download,
  FileSpreadsheet,
  Printer,
  ShieldCheck,
  Upload,
} from 'lucide-react';
import { api, downloadCsv } from '../lib/api.ts';
import type { AuthUser, OfflineTransaction, PortalStateSnapshot } from '../types.ts';
import { BalsonsLogo } from './BalsonsLogo.tsx';
import { SystemDiagnosticsPanel } from './SystemDiagnosticsPanel.tsx';
import { WorkspaceIntegrationsPanel } from './WorkspaceIntegrationsPanel.tsx';

interface ReportsAndAuditProps {
  user: AuthUser;
  snapshot: PortalStateSnapshot;
  offlineQueue: OfflineTransaction[];
  isOffline: boolean;
  onRefreshState: () => Promise<void>;
}

type ReportId =
  | 'DAILY_REGISTER'
  | 'PERSONS_INSIDE'
  | 'VEHICLES_INSIDE'
  | 'EMPLOYEE_MOVEMENTS'
  | 'TOOL_EQUIPMENT'
  | 'OPEN_OVERDUE'
  | 'WARNINGS_EXCEPTIONS'
  | 'OFFLINE_SYNC'
  | 'DAILY_SUMMARY'
  | 'AUDIT_ACTIVITY';

const REPORT_OPTIONS: { id: ReportId; label: string }[] = [
  { id: 'DAILY_REGISTER', label: 'Daily Gate Register' },
  { id: 'PERSONS_INSIDE', label: 'Current Persons Inside' },
  { id: 'VEHICLES_INSIDE', label: 'Current Vehicles Inside' },
  { id: 'EMPLOYEE_MOVEMENTS', label: 'Employee Movement Report' },
  { id: 'TOOL_EQUIPMENT', label: 'Tool & Equipment Movement Report' },
  { id: 'OPEN_OVERDUE', label: 'Open & Overdue Movements' },
  { id: 'WARNINGS_EXCEPTIONS', label: 'Warnings & Exceptions' },
  { id: 'OFFLINE_SYNC', label: 'Offline Synchronization Report' },
  { id: 'DAILY_SUMMARY', label: 'Daily Gate Summary Report' },
  { id: 'AUDIT_ACTIVITY', label: 'Audit Activity Report' },
];

export function ReportsAndAudit({
  user,
  snapshot,
  offlineQueue,
  isOffline,
  onRefreshState,
}: ReportsAndAuditProps) {
  const [subTab, setSubTab] = useState<'REPORTS' | 'AUDIT' | 'WORKSPACE' | 'ADMIN' | 'DIAGNOSTICS' | 'SIGNOFF'>('REPORTS');
  const [selectedReport, setSelectedReport] = useState<ReportId>('DAILY_REGISTER');
  const [auditSearch, setAuditSearch] = useState('');
  const [auditPage, setAuditPage] = useState(1);
  const [msg, setMsg] = useState<string | null>(null);

  // Admin config state
  const [gateLocationsText, setGateLocationsText] = useState(snapshot.config.gateLocations.join(', '));
  const [defaultGate, setDefaultGate] = useState(snapshot.config.defaultGateLocation);
  const [overdueHours, setOverdueHours] = useState(snapshot.config.overdueHoursThreshold);

  // Handover Sign-Off state
  const [signOffRemarks, setSignOffRemarks] = useState('');
  const [roster,setRoster]=useState('');
  const [importNote,setImportNote]=useState('');
  const [busy, setBusy] = useState(false);

  const isAdmin = user.role === 'ADMIN';

  const reportData = useMemo(() => {
    const today = siteDay();
    switch (selectedReport) {
      case 'PERSONS_INSIDE': {
        const list = snapshot.movements.filter(
          (m) => m.category === 'EMPLOYEE' && (m.status === 'OPEN' || m.status === 'OVERDUE')
        );
        return {
          headers: ['Movement ID', 'Emp Code', 'Name', 'Department', 'Gate', 'Entry Time', 'Warning'],
          rows: list.map((m) => [
            m.id,
            m.employeeCode,
            m.employeeName,
            m.department,
            m.gateLocation,
            new Date(m.entryTime).toLocaleString(),
            m.warningStatus,
          ]),
        };
      }
      case 'VEHICLES_INSIDE': {
        const list = snapshot.movements.filter(
          (m) => m.category === 'VEHICLE' && (m.status === 'OPEN' || m.status === 'OVERDUE')
        );
        return {
          headers: ['Movement ID', 'Vehicle No', 'Type', 'Driver', 'Mobile', 'Pass Ref', 'Entry Time'],
          rows: list.map((m) => [
            m.id,
            m.vehicleNumber,
            m.vehicleType,
            m.driverName,
            m.driverMobile,
            m.linkedPassRef || '—',
            new Date(m.entryTime).toLocaleString(),
          ]),
        };
      }
      case 'EMPLOYEE_MOVEMENTS': {
        const list = snapshot.movements.filter((m) => m.category === 'EMPLOYEE');
        return {
          headers: ['Movement ID', 'Emp Code', 'Name', 'Gate', 'Entry', 'Exit', 'Status', 'Warning'],
          rows: list.map((m) => [
            m.id,
            m.employeeCode,
            m.employeeName,
            m.gateLocation,
            new Date(m.entryTime).toLocaleString(),
            m.exitTime ? new Date(m.exitTime).toLocaleString() : '—',
            m.status,
            m.warningStatus,
          ]),
        };
      }
      case 'TOOL_EQUIPMENT': {
        const list = snapshot.challans;
        return {
          headers: ['Challan No', 'Class', 'From', 'To', 'Vehicle', 'Gate Entry No', 'Security In Date', 'Status'],
          rows: list.map((c) => [
            c.challanNo,
            c.movementClass,
            c.assetFrom,
            c.assetTo,
            c.vehicleNumber,
            c.gateMovementId || 'Pending',
            c.securityInDate || '—',
            c.status,
          ]),
        };
      }
      case 'OPEN_OVERDUE': {
        const list = snapshot.movements.filter((m) => m.status === 'OPEN' || m.status === 'OVERDUE');
        return {
          headers: ['Movement ID', 'Category', 'Subject', 'Gate', 'Entry Time', 'Due Date', 'Status'],
          rows: list.map((m) => [
            m.id,
            m.category,
            m.employeeName || m.vehicleNumber || m.challanNo,
            m.gateLocation,
            new Date(m.entryTime).toLocaleString(),
            m.expectedReturnDate || '—',
            m.status,
          ]),
        };
      }
      case 'WARNINGS_EXCEPTIONS': {
        const list = snapshot.movements.filter((m) => m.warningStatus !== 'NONE' || m.status === 'OVERDUE');
        return {
          headers: ['Movement ID', 'Subject', 'Warning Status', 'Details', 'Operator', 'Timestamp'],
          rows: list.map((m) => [
            m.id,
            m.employeeName || m.vehicleNumber || m.challanNo,
            m.warningStatus,
            m.warningDetails || m.remarks || '—',
            m.operatorName,
            new Date(m.entryTime).toLocaleString(),
          ]),
        };
      }
      case 'OFFLINE_SYNC': {
        return {
          headers: ['Local Tx ID', 'Type', 'Device ID', 'Operator', 'Event Time', 'Sync Status', 'Error'],
          rows: offlineQueue.map((q) => [
            q.local_tx_id,
            q.movement_type,
            q.device_id,
            q.operator_name,
            new Date(q.original_event_time).toLocaleString(),
            q.sync_status,
            q.last_error || '—',
          ]),
        };
      }
      case 'DAILY_SUMMARY': {
        const empToday = snapshot.movements.filter(
          (m) => m.category === 'EMPLOYEE' && siteDay(m.entryTime) === today
        ).length;
        const vehToday = snapshot.movements.filter(
          (m) => m.category === 'VEHICLE' && siteDay(m.entryTime) === today
        ).length;
        const eqToday = snapshot.movements.filter(
          (m) => m.category === 'TOOL_EQUIPMENT' && siteDay(m.entryTime) === today
        ).length;
        const openInside = snapshot.movements.filter((m) => m.status === 'OPEN' || m.status === 'OVERDUE').length;
        return {
          headers: ['Operational Metric', 'Daily Value', 'Rule / Scope'],
          rows: [
            ['Operation Schedule', snapshot.config.operationScheduleLabel, 'Fixed Daily Gate Operation'],
            ['Employee Entries Today', empToday, 'Includes induction warnings if any'],
            ['Vehicle Entries Today', vehToday, 'Normalized vehicle tracking'],
            ['Tool & Equipment Movements Today', eqToday, 'Approved challan mandatory'],
            ['Total Open / Overdue Movements', openInside, `Threshold: ${snapshot.config.overdueHoursThreshold}h`],
            ['Pending Offline Queue Items', offlineQueue.filter((q) => q.sync_status === 'PENDING_SYNC').length, 'Local device'],
          ],
        };
      }
      case 'AUDIT_ACTIVITY': {
        return {
          headers: ['Audit ID', 'Timestamp', 'Actor', 'Role', 'Action', 'Target', 'Details'],
          rows: snapshot.auditLogs.map((a) => [
            a.id,
            new Date(a.timestamp).toLocaleString(),
            a.actorName,
            a.actorRole,
            a.action,
            a.targetId,
            a.details,
          ]),
        };
      }
      case 'DAILY_REGISTER':
      default: {
        return {
          headers: ['Movement ID', 'Category', 'Subject', 'Gate', 'Entry Time', 'Exit Time', 'Status', 'Operator'],
          rows: snapshot.movements.map((m) => [
            m.id,
            m.category,
            m.employeeName || m.vehicleNumber || m.challanNo,
            m.gateLocation,
            new Date(m.entryTime).toLocaleString(),
            m.exitTime ? new Date(m.exitTime).toLocaleString() : '—',
            m.status,
            m.operatorName,
          ]),
        };
      }
    }
  }, [selectedReport, snapshot, offlineQueue]);

  const filteredAudit = useMemo(() => {
    const q = auditSearch.trim().toLowerCase();
    if (!q) return snapshot.auditLogs;
    return snapshot.auditLogs.filter(
      (a) =>
        a.action.toLowerCase().includes(q) ||
        a.targetId.toLowerCase().includes(q) ||
        a.actorName.toLowerCase().includes(q) ||
        a.details.toLowerCase().includes(q)
    );
  }, [auditSearch, snapshot.auditLogs]);

  async function handleExportCsv() {
    const label = REPORT_OPTIONS.find((r) => r.id === selectedReport)?.label || selectedReport;
    downloadCsv(
      `BALSONS_JTRWF_${selectedReport}_${siteDay()}.csv`,
      reportData.headers,
      reportData.rows
    );
    if (!isOffline) {
      try {
        await api.logReportExport(label, 'CSV');
        await onRefreshState();
      } catch {
        // Non-blocking audit notification
      }
    }
    setMsg(`Exported ${label} as CSV.`);
  }

  async function handlePrintReport() {
    const label = REPORT_OPTIONS.find((r) => r.id === selectedReport)?.label || selectedReport;
    if (!isOffline) {
      try {
        await api.logReportExport(label, 'PDF');
        await onRefreshState();
      } catch {
        // Non-blocking
      }
    }
    window.print();
  }

  async function handleSaveConfig(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const locs = gateLocationsText
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      await api.updateConfig({
        gateLocations: locs,
        defaultGateLocation: defaultGate,
        overdueHoursThreshold: Number(overdueHours),
      });
      await onRefreshState();
      setMsg('Gate configuration saved.');
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Failed to save configuration.');
    } finally {
      setBusy(false);
    }
  }

  async function handleExportBackup() {
    setBusy(true);
    try {
      const backup = await api.exportBackup();
      const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `BALSONS_JTRWF_BACKUP_${siteDay()}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      await onRefreshState();
      setMsg('Complete JSON database backup downloaded.');
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Backup export failed.');
    } finally {
      setBusy(false);
    }
  }

  async function handleRestoreBackup(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setBusy(true);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      await api.restoreBackup(parsed.data || parsed);
      await onRefreshState();
      setMsg('Portal database restored from JSON backup.');
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Restore failed.');
    } finally {
      setBusy(false);
    }
  }

  async function addRoster(){
    setBusy(true);
    try{
      const rows=roster.split(/\r?\n/).filter(x=>x.trim()).map(line=>line.split('\t').map(x=>x.trim()));
      if(rows[0]?.[0]?.toLowerCase()==='emp code')rows.shift();
      const employees=rows.map(row=>{
        if(row.length<8 || row.length>9)throw Error('Paste 8 or 9 columns from the template.');
        const [employeeCode,name,department,designation,inductionStatus,inductionExpiryDate,credentialStatus,credentialExpiryDate,clearanceNote='']=row;
        return {employeeCode,name,department,designation,inductionStatus:inductionStatus.toUpperCase() as 'VALID'|'EXPIRED',inductionExpiryDate,credentialStatus:credentialStatus.toUpperCase() as 'VALID'|'EXPIRED',credentialExpiryDate,clearanceNote};
      });
      const result=await api.syncEmployeesFromSheet(employees,true);
      setRoster('');setImportNote('Added '+result.count+' employees.');await onRefreshState();
    }catch(e){setImportNote(String(e))}finally{setBusy(false)}
  }

  async function handleSignOff(e: React.FormEvent) {
    e.preventDefault();
    if (isOffline) {
      setMsg('Handover sign-off requires an online connection.');
      return;
    }
    setBusy(true);
    try {
      await api.submitSignOff(signOffRemarks);
      await onRefreshState();
      setSignOffRemarks('');
      setMsg(
        `Digital handover sign-off recorded for ${user.role === 'ADMIN' ? 'Admin' : 'Gate Supervisor'}.`
      );
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Sign-off failed.');
    } finally {
      setBusy(false);
    }
  }

  const adminSign = snapshot.signOffs.find((s) => s.role === 'ADMIN');
  const supSign = snapshot.signOffs.find((s) => s.role === 'GATE_SUPERVISOR');

  return (
    <div className="space-y-4">
      <div className="no-print bg-white border border-slate-200 rounded-xl p-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg">
          <button
            type="button"
            onClick={() => setSubTab('REPORTS')}
            className={`px-3.5 py-2 rounded-md text-xs font-semibold ${
              subTab === 'REPORTS' ? 'bg-[#0B3B44] text-white' : 'text-slate-600'
            }`}
          >
            Reports & Exports
          </button>
          <button
            type="button"
            onClick={() => setSubTab('AUDIT')}
            className={`px-3.5 py-2 rounded-md text-xs font-semibold ${
              subTab === 'AUDIT' ? 'bg-[#0B3B44] text-white' : 'text-slate-600'
            }`}
          >
            Audit History ({snapshot.auditLogs.length})
          </button>
          <button
            type="button"
            onClick={() => setSubTab('SIGNOFF')}
            className={`px-3.5 py-2 rounded-md text-xs font-semibold ${
              subTab === 'SIGNOFF' ? 'bg-[#0B3B44] text-white' : 'text-slate-600'
            }`}
          >
            Handover Sign-Off
          </button>
          <button
            type="button"
            onClick={() => setSubTab('WORKSPACE')}
            className={`px-3.5 py-2 rounded-md text-xs font-semibold ${
              subTab === 'WORKSPACE' ? 'bg-[#0B3B44] text-white' : 'text-slate-600'
            }`}
          >
            Workspace & Apps Script
          </button>
          {isAdmin && (
            <>
              <button
                type="button"
                onClick={() => setSubTab('ADMIN')}
                className={`px-3.5 py-2 rounded-md text-xs font-semibold ${
                  subTab === 'ADMIN' ? 'bg-[#0B3B44] text-white' : 'text-slate-600'
                }`}
              >
                Admin Config & Backup
              </button>
              <button
                type="button"
                onClick={() => setSubTab('DIAGNOSTICS')}
                className={`px-3.5 py-2 rounded-md text-xs font-semibold ${
                  subTab === 'DIAGNOSTICS' ? 'bg-[#0B3B44] text-white' : 'text-slate-600'
                }`}
              >
                System Diagnostics
              </button>
            </>
          )}
        </div>
      </div>

      {msg && (
        <div className="no-print p-3 rounded-xl bg-slate-50 border border-slate-200 text-xs font-medium text-slate-800">
          {msg}
        </div>
      )}

      {/* REPORTS TAB */}
      {subTab === 'REPORTS' && (
        <div className="space-y-4">
          <div className="no-print bg-white border border-slate-200 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-3 flex-1">
              <FileSpreadsheet className="w-5 h-5 text-[#0B3B44] shrink-0" />
              <select
                value={selectedReport}
                onChange={(e) => setSelectedReport(e.target.value as ReportId)}
                className="w-full max-w-sm h-11 px-3 rounded-lg border border-slate-300 text-sm font-medium bg-white"
              >
                {REPORT_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleExportCsv}
                className="min-h-[42px] px-4 rounded-lg bg-[#00A8E8] hover:bg-[#0284C7] text-white text-xs font-semibold inline-flex items-center gap-1.5"
              >
                <Download className="w-4 h-4" />
                <span>Download CSV</span>
              </button>
              <button
                type="button"
                onClick={handlePrintReport}
                className="min-h-[42px] px-4 rounded-lg border border-slate-300 text-xs font-semibold text-slate-800 hover:bg-slate-50 inline-flex items-center gap-1.5"
              >
                <Printer className="w-4 h-4" />
                <span>Print A4 PDF</span>
              </button>
            </div>
          </div>

          <div className="print-only-container bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="hidden print:flex items-center justify-between p-4 border-b-2 border-[#0B3B44]">
              <div>
                <BalsonsLogo variant="light-bg" />
                <div className="text-[10px] font-semibold text-[#008AA8] mt-1">
                  Engineering Precision · Built for Reliability
                </div>
              </div>
              <div className="text-right text-xs">
                <div className="font-bold">
                  {REPORT_OPTIONS.find((r) => r.id === selectedReport)?.label}
                </div>
                <div className="font-mono">JTRWF · Generated {new Date().toLocaleString()}</div>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-slate-700 font-semibold">
                    {reportData.headers.map((h) => (
                      <th key={h} className="py-2.5 px-3.5 whitespace-nowrap">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {reportData.rows.length === 0 ? (
                    <tr>
                      <td colSpan={reportData.headers.length} className="py-8 text-center text-slate-500">
                        No records match this report.
                      </td>
                    </tr>
                  ) : (
                    reportData.rows.map((row, idx) => (
                      <tr key={idx} className="hover:bg-slate-50">
                        {row.map((cell, cIdx) => (
                          <td key={cIdx} className="py-2.5 px-3.5 font-mono text-[11px] tabular-nums text-slate-800">
                            {cell ?? '—'}
                          </td>
                        ))}
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* AUDIT HISTORY TAB */}
      {subTab === 'AUDIT' && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="p-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h3 className="text-base font-semibold text-slate-900">Immutable Gate Audit History</h3>
              <p className="text-xs text-slate-500">
                Traces every movement, warning, blocked exception, correction, challan print, offline sync, and sign-off.
              </p>
            </div>
            <input
              type="text"
              value={auditSearch}
              onChange={(e) => {
                setAuditSearch(e.target.value);
                setAuditPage(1);
              }}
              placeholder="Filter audit action, ID, operator…"
              className="h-10 px-3 rounded-lg border border-slate-300 text-xs w-full sm:w-64"
            />
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold">
                  <th className="py-2.5 px-4">Timestamp</th>
                  <th className="py-2.5 px-4">Actor & Role</th>
                  <th className="py-2.5 px-4">Action</th>
                  <th className="py-2.5 px-4">Target ID</th>
                  <th className="py-2.5 px-4">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredAudit.slice((auditPage - 1) * 15, auditPage * 15).map((a) => (
                  <tr key={a.id} className="hover:bg-slate-50">
                    <td className="py-2.5 px-4 font-mono tabular-nums text-slate-600 whitespace-nowrap">
                      {new Date(a.timestamp).toLocaleString()}
                    </td>
                    <td className="py-2.5 px-4 whitespace-nowrap">
                      <div className="font-medium text-slate-900">{a.actorName}</div>
                      <div className="text-[11px] text-slate-500">{a.actorRole}</div>
                    </td>
                    <td className="py-2.5 px-4 font-mono font-semibold text-[#0B3B44] whitespace-nowrap">
                      {a.action}
                    </td>
                    <td className="py-2.5 px-4 font-mono text-slate-800 whitespace-nowrap">{a.targetId}</td>
                    <td className="py-2.5 px-4 text-slate-700">{a.details}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="px-4 py-3 border-t border-slate-200 bg-slate-50 flex items-center justify-between text-xs text-slate-600">
            <span className="font-mono tabular-nums">
              {filteredAudit.length} audit entries · Page {auditPage} of{' '}
              {Math.max(1, Math.ceil(filteredAudit.length / 15))}
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={auditPage <= 1}
                onClick={() => setAuditPage((p) => Math.max(1, p - 1))}
                className="min-h-[32px] px-2.5 rounded border border-slate-300 bg-white disabled:opacity-40"
              >
                Prev
              </button>
              <button
                type="button"
                disabled={auditPage >= Math.max(1, Math.ceil(filteredAudit.length / 15))}
                onClick={() => setAuditPage((p) => p + 1)}
                className="min-h-[32px] px-2.5 rounded border border-slate-300 bg-white disabled:opacity-40"
              >
                Next
              </button>
            </div>
          </div>
        </div>
      )}

      {/* HANDOVER SIGN-OFF TAB */}
      {subTab === 'SIGNOFF' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <h3 className="text-lg font-semibold text-slate-900">JTRWF Gate Portal Completion Checklist</h3>
            <ul className="space-y-2.5 text-sm text-slate-700">
              {[
                'Online & offline employee entry/exit with expired induction/credential warning',
                'Vehicle entry/exit with normalized registration & mandatory open-entry linkage',
                'Tool & equipment exit verification locked to approved BALSONS asset challans',
                'A4 printable BALSONS asset challans with Security In Date, Gate Entry No., and Return closure',
                'Two-role enforcement (Admin & Gate Supervisor) with mandatory-reason audited corrections',
                'Idempotent offline synchronization & Admin conflict resolution queue',
                'Exportable CSV & A4 printable PDF operational reports',
              ].map((item) => (
                <li key={item} className="flex items-start gap-2.5">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                  <span>{item}</span>
                </li>
              ))}
            </ul>
          </div>

          <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <h3 className="text-lg font-semibold text-slate-900">Role Sign-Off Status</h3>
            <div className="space-y-3 text-xs">
              <div className="p-3 rounded-lg border border-slate-200 bg-slate-50">
                <div className="font-semibold text-slate-900">Admin Sign-Off</div>
                {adminSign ? (
                  <div className="text-emerald-800 mt-1">
                    Signed by {adminSign.signedByName} on {new Date(adminSign.signedAt).toLocaleString()} ·{' '}
                    {adminSign.remarks}
                  </div>
                ) : (
                  <div className="text-slate-500 mt-1">Pending Admin confirmation</div>
                )}
              </div>
              <div className="p-3 rounded-lg border border-slate-200 bg-slate-50">
                <div className="font-semibold text-slate-900">Gate Supervisor Sign-Off</div>
                {supSign ? (
                  <div className="text-emerald-800 mt-1">
                    Signed by {supSign.signedByName} on {new Date(supSign.signedAt).toLocaleString()} ·{' '}
                    {supSign.remarks}
                  </div>
                ) : (
                  <div className="text-slate-500 mt-1">Pending Gate Supervisor confirmation</div>
                )}
              </div>
            </div>

            <form onSubmit={handleSignOff} className="space-y-3 pt-2 border-t border-slate-100">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Sign-Off Remarks ({user.role === 'ADMIN' ? 'Admin' : 'Gate Supervisor'})
                </label>
                <input
                  type="text"
                  value={signOffRemarks}
                  onChange={(e) => setSignOffRemarks(e.target.value)}
                  placeholder="Verified JTRWF Gate operations & offline sync readiness"
                  className="w-full h-11 px-3 rounded-lg border border-slate-300 text-sm"
                />
              </div>
              <button
                type="submit"
                disabled={busy}
                className="w-full h-11 rounded-lg bg-[#0B3B44] hover:bg-[#072930] text-white text-sm font-semibold inline-flex items-center justify-center gap-2"
              >
                <ShieldCheck className="w-4 h-4" />
                <span>Sign Off as {user.role === 'ADMIN' ? 'Admin' : 'Gate Supervisor'}</span>
              </button>
            </form>
          </div>
        </div>
      )}

      {/* ADMIN CONFIG & BACKUP TAB */}
      {subTab === 'ADMIN' && isAdmin && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          <form onSubmit={handleSaveConfig} className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <h3 className="text-base font-semibold text-slate-900">Gate Operation Configuration</h3>
            <div className="text-xs text-slate-600 bg-slate-50 border border-slate-200 rounded-lg p-3">
              Schedule Mode: <strong>{snapshot.config.operationScheduleLabel}</strong> (Fixed daily operation)
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Gate Locations (comma-separated)
              </label>
              <input
                type="text"
                value={gateLocationsText}
                onChange={(e) => setGateLocationsText(e.target.value)}
                className="w-full h-11 px-3 rounded-lg border border-slate-300 text-sm"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Default Gate</label>
                <input
                  type="text"
                  value={defaultGate}
                  onChange={(e) => setDefaultGate(e.target.value)}
                  className="w-full h-11 px-3 rounded-lg border border-slate-300 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Overdue Alert (Hours)</label>
                <input
                  type="number"
                  min={1}
                  max={72}
                  value={overdueHours}
                  onChange={(e) => setOverdueHours(Number(e.target.value))}
                  className="w-full h-11 px-3 rounded-lg border border-slate-300 font-mono text-sm"
                />
              </div>
            </div>
            <button
              type="submit"
              disabled={busy}
              className="h-11 px-5 rounded-lg bg-[#0B3B44] text-white text-xs font-semibold"
            >
              Save Gate Configuration
            </button>
          </form>

          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <h3 className="text-base font-semibold text-slate-900">Database Backup & Recovery</h3>
            <p className="text-xs text-slate-600">
              Export a full JSON snapshot of JTRWF movements, asset challans, conflicts, and audit logs, or restore from an approved backup archive.
            </p>
            <div className="flex flex-wrap items-center gap-3 pt-2">
              <button
                type="button"
                disabled={busy}
                onClick={handleExportBackup}
                className="min-h-[44px] px-4 rounded-lg bg-[#00A8E8] hover:bg-[#0284C7] text-white text-xs font-semibold inline-flex items-center gap-2"
              >
                <Download className="w-4 h-4" />
                <span>Download JSON Backup</span>
              </button>

              <label className="min-h-[44px] px-4 rounded-lg border border-slate-300 text-xs font-semibold text-slate-800 hover:bg-slate-50 inline-flex items-center gap-2 cursor-pointer">
                <Upload className="w-4 h-4 text-[#0B3B44]" />
                <span>Restore JSON Backup</span>
                <input type="file" accept=".json,application/json" onChange={handleRestoreBackup} className="sr-only" />
              </label>
            </div>
          </div>

          <section className="lg:col-span-2 bg-white border border-slate-200 rounded-xl p-5 space-y-3">
            <h3 className="font-semibold">Add employees · {snapshot.employees.length} registered</h3>
            <a className="underline text-sm" href="/Employees_Clearance.tsv" download>Download blank roster template</a>
            <p className="text-sm">Paste rows from Excel or Sheets in template order. Use VALID or EXPIRED and YYYY-MM-DD dates. Existing codes are protected.</p>
            <textarea aria-label="Employee rows" className="w-full border rounded p-3 text-xs" rows={5} value={roster} onChange={e=>setRoster(e.target.value)} />
            <button disabled={busy||isOffline||!roster.trim()} onClick={addRoster} className="bg-[#0b3b44] text-white rounded-lg px-4 py-2 disabled:opacity-50">Add employees</button>
            <p role="status">{importNote}</p>
          </section>
        </div>
      )}
      {/* WORKSPACE & APPS SCRIPT TAB */}
      {subTab === 'WORKSPACE' && (
        <WorkspaceIntegrationsPanel
          user={user}
          snapshot={snapshot}
          offlineQueue={offlineQueue}
          isOffline={isOffline}
          onRefreshState={onRefreshState}
        />
      )}
      {/* ADMIN SYSTEM DIAGNOSTICS TAB */}
      {subTab === 'DIAGNOSTICS' && isAdmin && (
        <SystemDiagnosticsPanel
          user={user}
          snapshot={snapshot}
          offlineQueue={offlineQueue}
          isOffline={isOffline}
          onRefreshState={onRefreshState}
        />
      )}
    </div>
  );
}
