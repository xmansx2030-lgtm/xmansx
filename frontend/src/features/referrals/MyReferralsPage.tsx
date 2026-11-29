import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  Check,
  FilterX,
  Inbox,
  Search,
  Send,
  UserRound,
  UserRoundPlus,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";

import { adaptivePollingInterval, POLLING } from "@/app/polling";
import { Button } from "@/components/Button";
import { EmptyState } from "@/components/EmptyState";
import { ErrorState } from "@/components/ErrorState";
import { PageHeader } from "@/components/PageHeader";
import { Pagination } from "@/components/Pagination";
import { Spinner } from "@/components/Spinner";
import { getAttendanceSections } from "@/features/attendance/api";
import { schoolScopedKey, useMe } from "@/features/auth/useMe";
import {
  getMyReferrals,
  getReferralCandidates,
  type ReferralCandidate,
} from "@/features/referrals/api";
import { ReferralCreateCard } from "@/features/referrals/ReferralCreateCard";
import { ReferralDetailCard } from "@/features/referrals/ReferralDetailCard";
import { ReferralStatusBadge } from "@/features/referrals/ReferralsPage";
import { useActiveSchoolId } from "@/features/settings/hooks";
import { roleLabel, studentLabel, studentPluralLabel } from "@/utils/roles";

const teacherAttentionPollInterval = adaptivePollingInterval(POLLING.teacherAttention);
const referralDate = new Intl.DateTimeFormat("ar-SA-u-ca-gregory", { dateStyle: "medium" });

/** مساحة المعلم لإنشاء إحالة تمر بالوكيل المسؤول قبل المرشد. */
export function MyReferralsPage() {
  const schoolId = useActiveSchoolId();
  const me = useMe();
  const schoolType = me.data?.active_school?.school_type ?? "BOYS";
  const queryClient = useQueryClient();
  const [selectedReferral, setSelectedReferral] = useState<number | null>(null);
  const [selectedStudent, setSelectedStudent] = useState<ReferralCandidate | null>(null);
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [grade, setGrade] = useState("");
  const [section, setSection] = useState("");
  const [candidatePage, setCandidatePage] = useState(1);
  const [referralPage, setReferralPage] = useState(1);
  const [notice, setNotice] = useState<string | null>(null);
  const createForm = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (selectedStudent) createForm.current?.focus();
  }, [selectedStudent]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setSearch(searchInput.trim());
    }, 300);

    return () => window.clearTimeout(timer);
  }, [searchInput]);

  const sections = useQuery({
    queryKey: schoolScopedKey(schoolId, "attendance", "sections"),
    queryFn: ({ signal }) => getAttendanceSections(signal),
    enabled: schoolId > 0,
  });
  const candidates = useQuery({
    queryKey: schoolScopedKey(
      schoolId,
      "referral-candidates",
      search,
      grade,
      section,
      candidatePage,
    ),
    queryFn: ({ signal }) =>
      getReferralCandidates(
        {
          search: search || undefined,
          grade: grade ? Number(grade) : undefined,
          section: section ? Number(section) : undefined,
          page: candidatePage,
        },
        signal,
      ),
    enabled: schoolId > 0,
  });
  const list = useQuery({
    queryKey: schoolScopedKey(schoolId, "my-referrals", referralPage),
    queryFn: ({ signal }) => getMyReferrals({ page: referralPage }, signal),
    enabled: schoolId > 0,
    refetchInterval: teacherAttentionPollInterval,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: "always",
  });
  const openReferrals = useQuery({
    queryKey: schoolScopedKey(schoolId, "my-referrals", "summary", "OPEN"),
    queryFn: ({ signal }) => getMyReferrals({ status: "OPEN", page: 1 }, signal),
    enabled: schoolId > 0,
    refetchInterval: teacherAttentionPollInterval,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: "always",
  });

  const grades = useMemo(() => {
    const found = new Map<number, string>();
    for (const item of sections.data ?? []) {
      if (item.grade_id != null) found.set(item.grade_id, item.grade_name);
    }
    return [...found].map(([id, name]) => ({ id, name }));
  }, [sections.data]);
  const filteredSections = (sections.data ?? []).filter(
    (item) => grade === "" || item.grade_id === Number(grade),
  );

  const applySearch = (event: FormEvent) => {
    event.preventDefault();
    setCandidatePage(1);
    setSelectedStudent(null);
    setSearch(searchInput.trim());
  };
  const resetSearch = () => {
    setSearchInput("");
    setSearch("");
    setGrade("");
    setSection("");
    setCandidatePage(1);
    setSelectedStudent(null);
  };
  const finishReferral = (message: string, referralId: number) => {
    setNotice(message);
    setSelectedStudent(null);
    setReferralPage(1);
    setSelectedReferral(referralId);
    void queryClient.invalidateQueries({
      queryKey: schoolScopedKey(schoolId, "my-referrals"),
    });
  };

  const rows = list.data?.results ?? [];
  const total = list.data?.count ?? 0;
  const activeCount = openReferrals.data?.count ?? 0;
  const closedCount = Math.max(0, total - activeCount);
  const activeSummaryReady = openReferrals.isSuccess;
  const completeSummaryReady = activeSummaryReady && list.isSuccess;
  const studentSingular = studentLabel(schoolType);
  const studentPlural = studentPluralLabel(schoolType);
  const counselorLabel = roleLabel("COUNSELOR", schoolType);
  const hasSearchFilters = Boolean(searchInput.trim() || grade || section);
  const referralSummary = [
    { label: "قيد المتابعة", count: activeSummaryReady ? activeCount : "—" },
    { label: "مغلقة أو ملغاة", count: completeSummaryReady ? closedCount : "—" },
    { label: "إجمالي الإحالات", count: list.isSuccess ? total : "—" },
  ];

  return (
    <div className="ds-page teacher-care" data-testid="teacher-referrals-page">
      <PageHeader
        icon={Send}
        eyebrow={`مساحة ${roleLabel("TEACHER", schoolType)}`}
        title={`إحالات ${studentPlural}`}
        description={`أرسل إحالة إلى الوكيل المسؤول وتابع مسارها حتى الإغلاق أو تحويلها إلى ${counselorLabel}.`}
        tone="teacher"
        actions={(
          <a href="#my-referrals" className="teacher-care-header-link">
            <Inbox aria-hidden size={17} /> متابعة إحالاتي
          </a>
        )}
      >
        <dl className="teacher-care-numbers" aria-label="ملخص الإحالات">
          {referralSummary.map(({ label, count }) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{count}</dd>
            </div>
          ))}
        </dl>
      </PageHeader>

      {notice && <p role="status" className="teacher-care-success" data-testid="referral-done"><Check aria-hidden size={18} className="shrink-0" />{notice}</p>}

      <div className="teacher-referral-workspace">
        <section className="teacher-panel teacher-care-panel" aria-labelledby="new-referral-title">
          <div className="teacher-care-section-heading">
            <div className="flex items-start gap-3">
              <span className="teacher-care-icon">
                <UserRoundPlus aria-hidden size={21} />
              </span>
              <div>
                <h2 id="new-referral-title" className="text-lg font-bold text-slate-900">إنشاء تحويل جديد</h2>
                <p className="mt-1 text-sm leading-6 text-slate-600">اختر {studentSingular} لإدخال سبب الإحالة.</p>
              </div>
            </div>
          </div>

          <div className="teacher-care-panel-body space-y-4">
            <form className="teacher-referral-search teacher-care-fields" onSubmit={applySearch}>
              <label className="col-span-2 block text-sm font-bold text-slate-700">
                اسم {studentSingular}
                <span className="relative mt-1.5 block">
                  <Search aria-hidden size={17} className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 text-slate-500" />
                  <input
                    type="search"
                    value={searchInput}
                    onChange={(event) => {
                      setSearchInput(event.target.value);
                      setCandidatePage(1);
                      setSelectedStudent(null);
                    }}
                    placeholder={`ابحث باسم ${studentSingular}`}
                    className="min-h-11 w-full ps-10"
                    data-testid="referral-student-search"
                  />
                </span>
              </label>
              <label className="min-w-0 text-sm font-bold text-slate-700">
                الصف
                <select
                  value={grade}
                  onChange={(event) => {
                    setGrade(event.target.value);
                    setSection("");
                    setCandidatePage(1);
                    setSelectedStudent(null);
                  }}
                  className="mt-1.5 min-h-11 w-full"
                  data-testid="referral-grade-filter"
                >
                  <option value="">كل الصفوف</option>
                  {grades.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
                </select>
              </label>
              <label className="min-w-0 text-sm font-bold text-slate-700">
                الفصل
                <select
                  value={section}
                  onChange={(event) => {
                    setSection(event.target.value);
                    setCandidatePage(1);
                    setSelectedStudent(null);
                  }}
                  className="mt-1.5 min-h-11 w-full"
                  data-testid="referral-section-filter"
                >
                  <option value="">كل الفصول</option>
                  {filteredSections.map((item) => (
                    <option key={item.id} value={item.id}>{item.grade_name} / {item.name}{item.department ? ` / ${item.department}` : ""}</option>
                  ))}
                </select>
              </label>
              <div className="col-span-2 flex flex-wrap items-center gap-2">
                <Button type="submit" variant="secondary"><Search aria-hidden size={16} /> بحث</Button>
                {hasSearchFilters && (
                  <Button variant="ghost" onClick={resetSearch} aria-label="مسح فلاتر البحث">
                    <FilterX aria-hidden size={17} /> مسح الفلاتر
                  </Button>
                )}
              </div>
            </form>

            {candidates.isPending && <Spinner label={`جارٍ تحميل ${studentPlural}...`} />}
            {candidates.isError && <div className="space-y-2"><ErrorState error={candidates.error} /><Button variant="secondary" onClick={() => void candidates.refetch()}>إعادة البحث</Button></div>}
            {candidates.isSuccess && candidates.data.results.length === 0 && (
              <EmptyState title={schoolType === "GIRLS" ? "لا توجد طالبة مطابقة" : "لا يوجد طالب مطابق"} description="غيّر الاسم أو اختر صفًا أو فصلًا آخر." compact />
            )}
            {candidates.isSuccess && candidates.data.results.length > 0 && (
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-3">
                  <p className="text-sm font-bold text-slate-700">نتائج البحث</p>
                  <p className="text-xs text-slate-500" aria-live="polite">{candidates.data.count} {studentSingular}</p>
                </div>
                <ul className="grid gap-2" data-testid="referral-candidates">
                  {candidates.data.results.map((student) => {
                    const isSelected = selectedStudent?.id === student.id;
                    return (
                      <li key={student.id}>
                        <button
                          type="button"
                          onClick={() => {
                            setNotice(null);
                            setSelectedStudent(isSelected ? null : student);
                          }}
                          className="teacher-list-item teacher-candidate"
                          aria-pressed={isSelected}
                          aria-controls={isSelected ? "teacher-referral-composer" : undefined}
                          data-testid={`referral-candidate-${student.id}`}
                        >
                          <span className="teacher-care-avatar"><UserRound aria-hidden size={18} /></span>
                          <span className="min-w-0 flex-1">
                            <strong className="block break-words text-sm text-slate-900">{student.full_name}</strong>
                            <span className="mt-1 block text-xs text-slate-500">{student.grade.name} / {student.section.name}</span>
                          </span>
                          <span className="teacher-candidate-action">
                            {isSelected ? <Check aria-hidden size={16} /> : <ArrowLeft aria-hidden size={16} />}
                            <span className="sr-only">{isSelected ? "تم الاختيار" : "اختيار"}</span>
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
                <Pagination
                  page={candidatePage}
                  hasNext={Boolean(candidates.data.next)}
                  hasPrevious={Boolean(candidates.data.previous)}
                  onChange={(page: number) => {
                    setCandidatePage(page);
                    setSelectedStudent(null);
                  }}
                />
              </div>
            )}
            {selectedStudent && (
              <div id="teacher-referral-composer" ref={createForm} tabIndex={-1} className="teacher-scroll-target teacher-care-fields" aria-label="نموذج الإحالة">
                <ReferralCreateCard
                  key={selectedStudent.id}
                  student={{ id: selectedStudent.id, name: selectedStudent.full_name }}
                  onCreated={(id) => finishReferral("تم إرسال الإحالة إلى الوكيل المسؤول، ويمكنك متابعة مسارها أدناه.", id)}
                  onContributed={(id) => finishReferral("أضيفت ملاحظتك إلى ملف المتابعة المفتوح ويمكنك متابعته أدناه.", id)}
                  onCancel={() => {
                    document.querySelector<HTMLButtonElement>(`[data-testid="referral-candidate-${selectedStudent.id}"]`)?.focus();
                    setSelectedStudent(null);
                  }}
                />
              </div>
            )}
          </div>
        </section>

        <section id="my-referrals" tabIndex={-1} className="teacher-panel teacher-care-panel teacher-scroll-target" aria-labelledby="my-referrals-title">
          <div className="teacher-care-section-heading flex items-start gap-3">
            <span className="teacher-care-icon"><Inbox aria-hidden size={21} /></span>
            <div>
              <h2 id="my-referrals-title" className="text-lg font-bold text-slate-900">متابعة إحالاتي</h2>
              <p className="mt-1 text-sm leading-6 text-slate-600">حالة كل إحالة وآخر جهة أُسندت إليها.</p>
            </div>
          </div>
          <div className="teacher-care-panel-body space-y-3">
            {list.isPending && <Spinner label="جارٍ تحميل الإحالات..." />}
            {list.isError && <div className="space-y-2"><ErrorState error={list.error} /><Button variant="secondary" onClick={() => void list.refetch()}>إعادة المحاولة</Button></div>}
            {list.isSuccess && rows.length === 0 && (
              <EmptyState title="لا توجد إحالات" description={`لم تنشئ أي إحالة بعد. اختر ${studentLabel(schoolType, true)} من نموذج التحويل للبدء.`} testId="no-referrals" compact />
            )}
            {list.isSuccess && (
              <>
                <ul className="teacher-referral-ledger" data-testid="my-referrals-rows">
                  {rows.map((row) => (
                    <li key={row.id} data-testid={`referral-row-${row.id}`}>
                      <button
                        type="button"
                        className="teacher-list-item teacher-referral-row"
                        data-testid={`open-referral-${row.id}`}
                        aria-expanded={selectedReferral === row.id}
                        aria-controls={selectedReferral === row.id ? "referral-details" : undefined}
                        onClick={() => setSelectedReferral((current) => current === row.id ? null : row.id)}
                      >
                        <span className="flex flex-wrap items-center justify-between gap-2">
                          <strong className="break-words text-slate-900">{row.student.full_name}</strong>
                          <ReferralStatusBadge status={row.status} label={row.status_label} />
                        </span>
                        <span className="break-words text-sm text-slate-700">{row.category_label} · {row.reason_label}</span>
                        <span className="teacher-referral-row-meta">
                          <span>{row.assigned_counselor_name ?? row.assigned_vice_principal_name ?? "بانتظار التوزيع"}</span>
                          <time dateTime={row.created_at}>{referralDate.format(new Date(row.created_at))}</time>
                          <span className="teacher-referral-more"><span className="sr-only">التفاصيل</span><ArrowLeft aria-hidden size={16} /></span>
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
                <Pagination
                  page={referralPage}
                  hasNext={Boolean(list.data.next)}
                  hasPrevious={Boolean(list.data.previous)}
                  onChange={(page: number) => {
                    setReferralPage(page);
                    setSelectedReferral(null);
                  }}
                />
              </>
            )}
          </div>
        </section>
      </div>

      {selectedReferral !== null && (
        <ReferralDetailCard
          referralId={selectedReferral}
          onChanged={() => {
            void queryClient.invalidateQueries({ queryKey: schoolScopedKey(schoolId, "my-referrals") });
          }}
          onClose={() => {
            document.querySelector<HTMLButtonElement>(`[data-testid="open-referral-${selectedReferral}"]`)?.focus();
            setSelectedReferral(null);
          }}
        />
      )}
    </div>
  );
}
