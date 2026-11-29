import { useState } from 'react';
import { Link } from 'react-router-dom';
import { FileText, Eye, ShieldCheck, Unlock, Mail, Pencil, UserX, UserCheck, Briefcase } from 'lucide-react';
import Modal from '../common/Modal';
import StatusBadge from '../common/StatusBadge';
import ConfirmationDialog from '../common/ConfirmationDialog';
import DocumentPreview from '../documents/DocumentPreview';
import ComposeEmailModal from '../email/ComposeEmailModal';
import { useData } from '../../context/DataContext';
import { useToast } from '../../context/ToastContext';
import { useCurrentUser } from '../../hooks/useCurrentUser';
import { can } from '../../constants/permissions';
import { DOC_TYPES, STAGE_LABELS } from '../../constants';
import { formatCgpa, formatCtc } from '../../utils/format';
import { formatDate, formatFull } from '../../utils/dateUtils';

/** Admin view of a single student: record, documents, applications and workflow actions. */
export default function StudentDetailModal({ studentId, onClose }) {
  const { db, studentById, driveById, companyById, repo } = useData();
  const me = useCurrentUser();
  const toast = useToast();
  const [preview, setPreview] = useState(null);
  const [revision, setRevision] = useState(false);
  const [emailing, setEmailing] = useState(false);
  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState('');
  const [savingName, setSavingName] = useState(false);
  const [toggling, setToggling] = useState(false);
  const [spocDialog, setSpocDialog] = useState(false);
  const s = studentById.get(studentId);
  if (!s) return null;

  const docs = db.documents.filter((d) => d.studentId === s.id);
  const apps = db.applications.filter((a) => a.studentId === s.id);
  const canVerify = can(me.role, 'profile.verify');
  const isCdpc = me.role === 'CDPC';
  const active = s.active !== false;

  const saveName = async () => {
    setSavingName(true);
    const ok = await toast.result(repo.setStudentName(s.id, nameDraft), 'Name updated', `The name is now "${nameDraft.trim()}" everywhere.`);
    setSavingName(false);
    if (ok) setEditingName(false);
  };

  return (
    <>
      <Modal
        open={!preview && !emailing && !editingName && !toggling && !spocDialog}
        onClose={onClose}
        size="xl"
        title={`${s.name} · ${s.roll}`}
        description={`${s.degree} · ${s.branch} · ${s.email}`}
        footer={(
          <>
            {canVerify && s.verification === 'VERIFIED' && can(me.role, 'student.unlock') && (
              <button type="button" className="btn btn-danger-soft mr-auto" onClick={() => setRevision(true)}><Unlock className="h-4 w-4" /> Unlock &amp; request revision</button>
            )}
            {canVerify && s.verification === 'PENDING' && (
              <Link to={`/admin/document-review/${s.id}`} className="btn btn-primary" onClick={onClose}><ShieldCheck className="h-4 w-4" /> Open verification workspace</Link>
            )}
            {isCdpc && (
              <button type="button" className={`btn ${active ? 'btn-danger-soft' : 'btn-secondary'}`} onClick={() => setToggling(true)}>
                {active ? <><UserX className="h-4 w-4" /> Deactivate</> : <><UserCheck className="h-4 w-4" /> Reactivate</>}
              </button>
            )}
            {isCdpc && active && (
              <button type="button" className="btn btn-secondary" onClick={() => setSpocDialog(true)}>
                <Briefcase className="h-4 w-4" /> {s.isSpoc ? 'Remove SPOC role' : 'Make SPOC'}
              </button>
            )}
            {isCdpc && <button type="button" className="btn btn-secondary" onClick={() => { setNameDraft(s.name); setEditingName(true); }}><Pencil className="h-4 w-4" /> Edit name</button>}
            {isCdpc && active && <button type="button" className="btn btn-secondary" onClick={() => setEmailing(true)}><Mail className="h-4 w-4" /> Email student</button>}
            <button type="button" className="btn btn-secondary" onClick={onClose}>Close</button>
          </>
        )}
      >
        <div className="grid gap-5 lg:grid-cols-2">
          <section>
            {!active && (
              <p className="mb-2 rounded-md bg-danger-50 p-2 text-xs text-danger">
                This account is <strong>deactivated</strong>: the student cannot sign in and is not emailed. Their records are kept.
              </p>
            )}
            <div className="mb-2 flex flex-wrap gap-1.5">
              {!active && <StatusBadge status="DEACTIVATED" label="Deactivated" />}
              {s.isSpoc && <StatusBadge status="ASSIGNMENT" label="Student SPOC" />}
              <StatusBadge status={s.verification} icon />
              {s.locked && <StatusBadge status="LOCKED" icon />}
              <StatusBadge status={s.placement} label={s.placedCompany ? `Placed · ${s.placedCompany}` : undefined} />
            </div>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
              {[
                ['CGPA', formatCgpa(s.cgpa)], ['Backlogs', s.backlogs], ['Class 10', s.class10 ? `${Number(s.class10).toFixed(2)} %` : '—'],
                ['Class 12', s.class12 ? `${Number(s.class12).toFixed(2)} %` : '—'], ['Semester SGPA', (s.semCgpa || []).join(', ') || '—'],
                ['Graduation', s.gradYear], ['Phone', s.phone || '—'], ['Skills', (s.skills || []).join(', ') || '—'],
                ['Verified by', s.verifiedBy || '—'], ['Verified on', s.verifiedAt ? formatFull(s.verifiedAt) : '—'],
              ].map(([k, v]) => (
                <div key={k} className="border-b border-line pb-1.5"><dt className="text-[11px] text-ink-muted">{k}</dt><dd className="font-medium">{v}</dd></div>
              ))}
            </dl>
            {s.revisionReason && <p className="mt-3 rounded-md bg-danger-50 p-2 text-xs text-danger">{s.revisionReason}</p>}
          </section>
          <section>
            <p className="eyebrow mb-2">Documents ({docs.length})</p>
            <ul className="divide-y divide-line rounded-lg border border-line">
              {docs.length === 0 && <li className="p-3 text-xs text-ink-muted">No documents uploaded.</li>}
              {docs.map((d) => (
                <li key={d.id} className="flex items-center gap-2 px-3 py-2">
                  <FileText className="h-4 w-4 shrink-0 text-ink-muted" />
                  <span className="min-w-0 flex-1"><span className="block truncate text-[13px] font-medium">{d.label || DOC_TYPES[d.type].label}</span><span className="mono block truncate text-[11px] text-ink-muted">{d.fileName}</span></span>
                  <StatusBadge status={d.status} />
                  <button type="button" className="btn btn-ghost btn-xs" onClick={() => setPreview(d)} aria-label={`View ${d.fileName}`}><Eye className="h-3.5 w-3.5" /></button>
                </li>
              ))}
            </ul>
            <p className="eyebrow mb-2 mt-4">Applications ({apps.length})</p>
            <ul className="divide-y divide-line rounded-lg border border-line">
              {apps.length === 0 && <li className="p-3 text-xs text-ink-muted">No applications.</li>}
              {apps.map((a) => {
                const d = driveById.get(a.driveId);
                return (
                  <li key={a.id} className="flex items-center justify-between gap-2 px-3 py-2 text-[13px]">
                    <span className="min-w-0"><span className="block truncate font-medium">{companyById.get(d?.companyId)?.name} — {d?.role}</span><span className="block text-[11px] text-ink-muted">{formatCtc(d?.ctc)} · applied {formatDate(a.appliedAt)}</span></span>
                    <StatusBadge status={a.stage} label={STAGE_LABELS[a.stage]} />
                  </li>
                );
              })}
            </ul>
          </section>
        </div>
      </Modal>

      <Modal open={Boolean(preview)} onClose={() => setPreview(null)} title={preview?.fileName} size="lg">
        {preview && <div className="-mx-5 -my-4"><DocumentPreview doc={preview} student={s} height="h-[65vh]" /></div>}
      </Modal>

      <Modal
        open={editingName}
        onClose={() => setEditingName(false)}
        title={`Edit name · ${s.roll}`}
        description="Updates the name on the profile, login account and onboarding list. The change is recorded in the audit trail."
        size="sm"
        footer={(
          <>
            <button type="button" className="btn btn-secondary" onClick={() => setEditingName(false)}>Cancel</button>
            <button type="button" className="btn btn-primary" disabled={savingName || nameDraft.trim().length < 2 || nameDraft.trim() === s.name} onClick={saveName}>
              {savingName ? 'Saving…' : 'Save name'}
            </button>
          </>
        )}
      >
        <label className="block text-[13px] font-medium" htmlFor="student-name-edit">Full name</label>
        <input id="student-name-edit" className="input mt-1" value={nameDraft} maxLength={80} autoFocus
          onChange={(e) => setNameDraft(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && nameDraft.trim().length >= 2) saveName(); }} />
        <p className="mt-1 text-[11px] text-ink-muted">Letters, spaces, dot, apostrophe and hyphen. Currently: {s.name}</p>
      </Modal>

      <ConfirmationDialog
        open={spocDialog}
        onClose={() => setSpocDialog(false)}
        tone={s.isSpoc ? 'danger' : 'primary'}
        title={s.isSpoc ? `Remove SPOC role from ${s.name}?` : `Make ${s.name} a student SPOC?`}
        confirmLabel={s.isSpoc ? 'Remove SPOC role' : 'Make SPOC'}
        message={s.isSpoc
          ? 'They go back to being a student only. Reassign their companies first. Their student profile and applications are not changed.'
          : <>Same login ({s.email}). They will land in the <strong>SPOC workspace</strong> and can use <strong>Switch to My Candidate Feed</strong> to apply for jobs as a student. They can never apply to drives of companies they manage. Then assign them companies in Recruitments / Companies &amp; SPOCs.</>}
        onConfirm={async () => {
          await toast.result(repo.setStudentSpoc(s.id, !s.isSpoc), s.isSpoc ? 'SPOC role removed' : 'Student SPOC added',
            s.isSpoc ? `${s.name} is a student only again.` : `${s.name} can now be assigned companies. Ask them to sign in again.`);
          setSpocDialog(false);
        }}
      />

      <ConfirmationDialog
        open={toggling}
        onClose={() => setToggling(false)}
        tone={active ? 'danger' : 'primary'}
        title={active ? `Deactivate ${s.name}?` : `Reactivate ${s.name}?`}
        confirmLabel={active ? 'Deactivate' : 'Reactivate'}
        requireReason={active}
        reasonLabel="Reason (kept in the audit trail)"
        reasonPlaceholder="e.g. Onboarded by mistake / left the institute"
        message={active
          ? 'The student will no longer be able to sign in and will not receive emails. Nothing is deleted: applications, documents and history are kept, and you can reactivate the account later.'
          : 'The student will be able to sign in again with their existing password.'}
        onConfirm={async (reason) => {
          await toast.result(repo.setStudentActive(s.id, !active, reason), active ? 'Student deactivated' : 'Student reactivated',
            active ? 'They can no longer sign in.' : 'They can sign in again.');
          setToggling(false);
        }}
      />

      <ComposeEmailModal open={emailing} onClose={() => setEmailing(false)} initialKind="CUSTOM" preselect={[s.id]} title={`Email ${s.name}`} />

      <ConfirmationDialog
        open={revision}
        onClose={() => setRevision(false)}
        tone="danger"
        title="Unlock profile and request revision?"
        confirmLabel="Unlock profile"
        requireReason
        reasonLabel="Reason shown to the student"
        reasonPlaceholder="e.g. Grade card re-issued by academic section — please re-upload"
        message={`${s.name}'s verified record will be unlocked. Eligibility for new drives is suspended until it is re-verified.`}
        onConfirm={async (reason) => {
          await toast.result(repo.requestRevision(me.actor, s.id, reason), 'Profile unlocked', 'The student has been asked to revise their record.');
          setRevision(false);
        }}
      />
    </>
  );
}
