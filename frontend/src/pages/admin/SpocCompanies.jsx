import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Building2, Briefcase, Users, Clock, Plus, Zap, Pencil, Mail, AlertTriangle, Send, ShieldCheck } from 'lucide-react';
import PageHeader from '../../components/common/PageHeader';
import StatCard from '../../components/common/StatCard';
import StatusBadge from '../../components/common/StatusBadge';
import EmptyState from '../../components/common/EmptyState';
import Countdown from '../../components/common/Countdown';
import DriveFormModal from '../../components/admin/DriveFormModal';
import Modal from '../../components/common/Modal';
import FormField from '../../components/forms/FormField';
import ComposeEmailModal from '../../components/email/ComposeEmailModal';
import { useData } from '../../context/DataContext';
import { useAuth } from '../../context/AuthContext';
import { useToast } from '../../context/ToastContext';
import { useCurrentUser } from '../../hooks/useCurrentUser';
import { ROLES } from '../../constants';
import { formatCtc } from '../../utils/format';
import { formatDate } from '../../utils/dateUtils';

export default function SpocCompanies() {
  const { db, adminById, studentById, repo } = useData();
  const me = useCurrentUser();
  const { switchToStudent } = useAuth();
  const toast = useToast();
  const navigate = useNavigate();
  const [modal, setModal] = useState(null); // { company, drive }
  const [compose, setCompose] = useState(null); // { companyId, driveId, kind, preselect }
  const [proposeOpen, setProposeOpen] = useState(false);

  const isSpoc = me.role === ROLES.SPOC;
  const companies = useMemo(() => db.companies
    .filter((c) => c.status === 'APPROVED')
    .filter((c) => (isSpoc ? c.spocId === me.admin?.id : true))
    .sort((a, b) => a.name.localeCompare(b.name)), [db.companies, isSpoc, me.admin]);

  // Companies this SPOC brought that CDPC has not approved yet.
  const pending = isSpoc ? db.companies.filter((c) => c.status === 'PENDING_APPROVAL' && c.spocId === me.admin?.id) : [];
  const companyIds = new Set(companies.map((c) => c.id));
  const drives = db.drives.filter((d) => companyIds.has(d.companyId));
  const driveIds = new Set(drives.map((d) => d.id));
  const apps = db.applications.filter((a) => driveIds.has(a.driveId));
  const liveDrives = drives.filter((d) => d.status === 'OPEN' && new Date(d.deadline).getTime() > Date.now()).length;
  const pendingActions = apps.filter((a) => a.stage === 'APPLIED' || a.stage === 'UNDER_REVIEW').length;

  const linked = isSpoc && me.admin?.linkedStudentId ? studentById.get(me.admin.linkedStudentId) : null;

  const switchToCandidate = async () => {
    const res = await switchToStudent();
    if (res.ok) {
      navigate('/student/opportunities');
      toast.info('Switched to candidate feed', `You are now browsing as ${linked.name} (${linked.roll}).`);
    } else {
      toast.error('Could not switch', res.error);
    }
  };

  return (
    <>
      <ProposeCompanyModal open={proposeOpen} onClose={() => setProposeOpen(false)} repo={repo} toast={toast} />
      <PageHeader
        title="Assigned Companies"
        description="CDPC assigns you a company after its emailed form is approved. You create the JAF and its deadline, then coordinate applicants."
        actions={isSpoc && (
          <button type="button" className="btn btn-primary" onClick={() => setProposeOpen(true)}><Plus className="h-4 w-4" /> Propose new company</button>
        )}
      />

      {pending.length > 0 && (
        <section className="mb-4 rounded-xl border border-warning/30 bg-warning-50 p-4">
          <p className="flex items-center gap-2 text-sm font-semibold text-amber-800"><Clock className="h-4 w-4" /> Awaiting CDPC approval ({pending.length})</p>
          <ul className="mt-2 space-y-1 text-sm text-ink">
            {pending.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center gap-2">
                <span className="font-medium">{c.name}</span>
                {c.industry && <span className="text-xs text-ink-muted">· {c.industry}</span>}
                <StatusBadge status="PENDING_APPROVAL" />
              </li>
            ))}
          </ul>
          <p className="mt-2 text-xs text-ink-muted">You can create JAFs for these companies once CDPC approves them.</p>
        </section>
      )}

      {linked && (
        <div className="mb-4 flex flex-col gap-2 rounded-xl border border-brand/20 bg-brand-50 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-sm text-ink"><strong>You are also a candidate.</strong> Browse drives and apply to other companies with your own profile.</p>
          <button type="button" className="btn btn-primary btn-sm shrink-0" onClick={switchToCandidate}><Zap className="h-3.5 w-3.5" /> Switch to My Candidate Feed</button>
        </div>
      )}

      <section className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard icon={Building2} label={isSpoc ? 'Assigned companies' : 'Approved companies'} value={companies.length} tone="blue" />
        <StatCard icon={Briefcase} label="Live drives" value={liveDrives} tone="green" />
        <StatCard icon={Users} label="Total applicants" value={apps.length} tone="violet" />
        <StatCard icon={Clock} label="Pending stage actions" value={pendingActions} tone="amber" hint="Applied + under review" />
      </section>

      {companies.length === 0 ? (
        <div className="card">
          <EmptyState icon={Building2} title="No companies assigned yet" description="CDPC will assign companies to you once their recruiter forms are approved." />
        </div>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {companies.map((c) => {
            const cDrives = drives.filter((d) => d.companyId === c.id).sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
            const published = cDrives.some((d) => d.status !== 'DRAFT');
            const spoc = adminById.get(c.spocId);
            return (
              <article key={c.id} className="card card-pad flex flex-col">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="eyebrow !text-brand">{c.name}</p>
                    <p className="mt-1 flex items-center gap-1 truncate text-xs text-ink-muted"><Mail className="h-3 w-3 shrink-0" /> Recruiter: {c.recruiterEmail}</p>
                    <p className="text-xs text-ink-muted">Approved by CDPC on {formatDate(c.approvedAt)}</p>
                    {!isSpoc && <p className="text-xs text-ink-muted">SPOC: <strong className="text-ink">{spoc?.name || 'Unassigned'}</strong></p>}
                    <p className="flex items-center gap-1 text-xs text-ink-muted"><ShieldCheck className="h-3 w-3 shrink-0" /> Verifier: <strong className="text-ink">{adminById.get(c.verifierId)?.name || 'Unassigned'}</strong></p>
                  </div>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm shrink-0"
                    disabled={!c.active}
                    onClick={() => setModal({ company: c, drive: null })}
                  >
                    <Plus className="h-3.5 w-3.5" /> Create JAF
                  </button>
                </div>

                {!c.active && (
                  <p className="mt-3 rounded-md bg-canvas px-3 py-2 text-xs text-ink-soft">This company is inactive. CDPC must reactivate it before new JAFs can be published.</p>
                )}

                {cDrives.length > 0 && (
                  <ul className="mt-3 divide-y divide-line rounded-lg border border-line">
                    {cDrives.map((d) => {
                      const count = db.applications.filter((a) => a.driveId === d.id).length;
                      const closed = new Date(d.deadline).getTime() <= Date.now();
                      return (
                        <li key={d.id} className="flex flex-col gap-2 px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between">
                          <div className="min-w-0">
                            <p className="flex flex-wrap items-center gap-1.5 text-sm font-semibold text-ink">
                              {d.role} <span className="font-normal text-ink-soft">· {formatCtc(d.ctc)}</span> <StatusBadge status={d.status} />
                            </p>
                            <p className="text-[11.5px] text-ink-muted">
                              {count} applicant{count === 1 ? '' : 's'} · {closed ? 'closed' : <>closes in <Countdown to={d.deadline} className="font-semibold text-ink" /></>}
                            </p>
                          </div>
                          <div className="flex shrink-0 gap-1">
                            <Link to={`/admin/spoc/roster?drive=${d.id}`} className="btn btn-secondary btn-xs">Roster</Link>
                            <Link to={`/admin/spoc/bulk-shortlist?drive=${d.id}`} className="btn btn-secondary btn-xs">Parser</Link>
                            {d.status === 'OPEN' && <button type="button" className="btn btn-soft btn-xs" onClick={() => setCompose({ companyId: c.id, driveId: d.id, kind: 'INVITATION', preselect: [] })}><Send className="h-3.5 w-3.5" /> Invite</button>}
                            {count > 0 && <button type="button" className="btn btn-ghost btn-xs" onClick={() => setCompose({ companyId: c.id, driveId: d.id, kind: 'CUSTOM', preselect: [...new Set(db.applications.filter((a) => a.driveId === d.id && a.stage !== 'WITHDRAWN').map((a) => a.studentId))] })}><Mail className="h-3.5 w-3.5" /> Email</button>}
                            <button type="button" className="btn btn-ghost btn-xs" onClick={() => setModal({ company: c, drive: d })} aria-label={`Edit ${d.role}`}><Pencil className="h-3.5 w-3.5" /> Edit</button>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}

                {!published && (
                  <div className="mt-3 flex items-start gap-2 rounded-lg border border-warning/30 bg-warning-50 px-3 py-2.5 text-xs text-amber-800">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
                    <span><strong>JAF not created yet</strong> — Students cannot see this company until you publish its JAF with a deadline.</span>
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}

      <DriveFormModal
        open={Boolean(modal)}
        onClose={() => setModal(null)}
        drive={modal?.drive || null}
        companyId={modal?.company.id}
        lockCompany
        companies={modal ? [modal.company] : []}
      />

      <ComposeEmailModal
        open={Boolean(compose)}
        onClose={() => setCompose(null)}
        companyId={compose?.companyId}
        driveId={compose?.driveId}
        initialKind={compose?.kind || 'INVITATION'}
        preselect={compose?.preselect || []}
      />
    </>
  );
}


/** SPOC proposes a company they brought to campus; CDPC approves it from Companies & SPOCs. */
function ProposeCompanyModal({ open, onClose, repo, toast }) {
  const empty = { name: '', industry: '', website: '', contactName: '', recruiterEmail: '', phone: '', description: '' };
  const [v, setV] = useState(empty);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const set = (k) => (e) => setV({ ...v, [k]: e.target.value });
  const submit = async () => {
    if (v.name.trim().length < 2) { setError('Company name is required.'); return; }
    setBusy(true);
    const res = await repo.proposeCompany(Object.fromEntries(Object.entries(v).map(([k, x]) => [k, x.trim()])));
    setBusy(false);
    if (!res.ok) { setError(res.error); return; }
    toast.success('Sent for CDPC approval', `${v.name.trim()} will appear in your companies once approved.`);
    setV(empty); setError(''); onClose();
  };
  return (
    <Modal open={open} onClose={onClose} size="md" title="Propose a new company"
      description="For a company you brought to campus. CDPC reviews and approves it; then you can create its JAF."
      footer={<><button type="button" className="btn btn-secondary" onClick={onClose}>Cancel</button>
        <button type="button" className="btn btn-primary" disabled={busy} onClick={submit}>{busy ? 'Sending…' : 'Send for approval'}</button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <FormField label="Company name" required className="sm:col-span-2"><input className="input" value={v.name} maxLength={120} onChange={set('name')} /></FormField>
        <FormField label="Industry"><input className="input" value={v.industry} maxLength={120} onChange={set('industry')} /></FormField>
        <FormField label="Website"><input className="input" value={v.website} maxLength={255} onChange={set('website')} placeholder="https://" /></FormField>
        <FormField label="Recruiter name"><input className="input" value={v.contactName} maxLength={120} onChange={set('contactName')} /></FormField>
        <FormField label="Recruiter email"><input className="input" type="email" value={v.recruiterEmail} maxLength={254} onChange={set('recruiterEmail')} /></FormField>
        <FormField label="Recruiter phone"><input className="input" value={v.phone} maxLength={32} onChange={set('phone')} /></FormField>
        <FormField label="About the opportunity" className="sm:col-span-2"><textarea className="input min-h-[80px]" value={v.description} maxLength={600} onChange={set('description')} /></FormField>
      </div>
      {error && <p className="mt-3 text-sm text-danger">{error}</p>}
    </Modal>
  );
}
