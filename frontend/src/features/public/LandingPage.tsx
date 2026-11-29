import { useQuery } from "@tanstack/react-query";
import {
  ArrowLeft,
  BarChart3,
  BellRing,
  Building2,
  Check,
  ChevronDown,
  ClipboardCheck,
  Clock3,
  DoorOpen,
  GraduationCap,
  HeartHandshake,
  LogIn,
  Menu,
  MessageCircle,
  RefreshCw,
  Settings2,
  ShieldCheck,
  UsersRound,
  X,
} from "lucide-react";
import { useRef, useState } from "react";
import { Link } from "react-router-dom";

import { withReturnTo } from "@/features/auth/returnTo";
import { getPublicPlans, type PublicPlan } from "@/features/public/api";
import { formatPlanDuration } from "@/utils/planDuration";
import { HOME_QUESTIONS, PUBLIC_FEATURES } from "@/seo/content";
import { supportWhatsAppUrl } from "@/utils/supportWhatsApp";
import schoolDay from "./assets/school-day.webp";
import "./landing.css";

const NAVIGATION = [
  { label: "مزايا المنصة", href: "#capabilities" },
  { label: "لأولياء الأمور", href: "#families" },
  { label: "الباقات", href: "#plans" },
  { label: "الأسئلة الشائعة", href: "#questions" },
];

const CAPABILITIES = [
  {
    icon: ClipboardCheck,
    title: "الحضور والغياب",
    description: "يُحضّر المعلم الحصص، وتتابع الإدارة اكتمال التحضير والغياب والتأخر الصباحي. تدعم المنصة رموز QR وأجهزة الحضور عند إعدادها.",
  },
  {
    icon: DoorOpen,
    title: "الاستئذان وبوابة الخروج",
    description: "يسجّل المدير أو الوكيل الاستئذان. يظهر للحارس ضمن قائمة اليوم، ويُحفظ وقت الخروج الفعلي بعد تأكيده عند البوابة.",
  },
  {
    icon: HeartHandshake,
    title: "المتابعة الطلابية",
    description: "راجع الأعذار والإنذارات والإحالات من ملف الطالب، وتابع الحالة مع المرشد والإدارة حسب صلاحية كل دور.",
  },
  {
    icon: BellRing,
    title: "التواصل مع الأسرة",
    description: "شارك التنبيهات والردود عبر بوابة ولي الأمر، وراجع المستلمين قبل إرسال رسائل الغياب النصية عبر مزوّد المدرسة.",
  },
  {
    icon: BarChart3,
    title: "التقارير وملف الطالب",
    description: "تابع مؤشرات المواظبة وسجل الطالب، وصفِّ التقارير حسب الفترة وصدّر البيانات المتاحة للمتابعة داخل المدرسة.",
  },
  {
    icon: Settings2,
    title: "إعداد المدرسة والصلاحيات",
    description: "اضبط العام الدراسي والجداول والحصص، واستورد بيانات الطلاب والموظفين، وحدّد من يصل إلى كل مهمة.",
  },
];

const SCHOOL_STEPS = [
  { title: "سجّل مدرستك", description: "اختر باقة متاحة للتسجيل وأدخل بيانات المدرسة وحساب المدير." },
  { title: "جهّز بيئة العمل", description: "اضبط العام والجداول، واستورد بيانات الطلاب والموظفين، ووزّع الصلاحيات." },
  { title: "ابدأ متابعة اليوم", description: "ابدأ التحضير، وفعّل تسجيل أولياء الأمور عندما تكون المدرسة جاهزة لاستقبالهم." },
];

const QUESTIONS = [
  ...HOME_QUESTIONS,
  {
    question: "كيف أدخل بصفتي معلّمًا أو موظفًا؟",
    answer: "استخدم بيانات حسابك المدرسي لتسجيل الدخول. إذا لم تستلم بياناتك بعد، تواصل مع إدارة مدرستك لتجهيز الحساب وصلاحياته.",
  },
  {
    question: "كيف أنشئ حساب ولي أمر لأول مرة؟",
    answer: "اطلب رابط تسجيل ولي الأمر من مدرسة ابنك وقدّم الطلب من الرابط. تراجع المدرسة الطلب، ثم تستلم رابط التفعيل لإنشاء حسابك أو ربط الطالب بحسابك الحالي.",
  },
  {
    question: "هل يمكنني متابعة أبنائي في أكثر من مدرسة؟",
    answer: "نعم. يظهر كل ابن بعد اعتماد علاقته بحسابك من مدرسته. يمكنك تصفية «طلباتي» حسب الابن أو المدرسة ومتابعة قرار كل طلب من التنبيه المرتبط به.",
  },
  {
    question: "متى أقدّم عذرًا أو طلب مراجعة للحضور؟",
    answer: "يُقدَّم العذر للغياب الكامل من حساب لديه صلاحية تقديم الطلبات. إذا احتجت إلى التحقق من تسجيل غياب حصة، يمكنك تقديم طلب مراجعة حضور وإرساله إلى المدرسة.",
  },
  {
    question: "كيف توثّق المدرسة خروج الطالب؟",
    answer: "يسجّل المدير أو الوكيل الاستئذان ووقت الخروج المصرّح به. عند خروج الطالب، يؤكّد الحارس العملية في محطة البوابة ويُحفظ وقت الخروج الفعلي في السجل.",
  },
  {
    question: "كيف تعمل رسائل الغياب النصية؟",
    answer: "تضبط المدرسة حسابها لدى مزوّد الرسائل، ثم يراجع المدير أو الوكيل الغياب والمستلمين قبل تأكيد إرسال رسائل الغياب المؤهلة.",
  },
];

const STAFF_LOGIN = "/login";
const PARENT_LOGIN = withReturnTo(STAFF_LOGIN, "/parent");
const CONTACT_URL = supportWhatsAppUrl("السلام عليكم، أود معرفة المزيد عن منصة المواظبة XMANSX.");

function Brand() {
  return (
    <Link to="/" className="mo-brand" aria-label="منصة المواظبة، الرئيسية">
      <img src="/icons/pwa-192.png" width="44" height="44" alt="" />
      <span>منصة <strong>المواظبة</strong></span>
    </Link>
  );
}

function LandingHeader() {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);

  return (
    <header className="mo-header" onKeyDown={(event) => {
      if (event.key === "Escape" && menuOpen) {
        setMenuOpen(false);
        menuButton.current?.focus();
      }
    }}>
      <div className="mo-container mo-header-inner">
        <Brand />
        <nav className="mo-desktop-nav" aria-label="التنقل العام">
          {NAVIGATION.map(({ href, label }) => <a key={href} href={href}>{label}</a>)}
        </nav>
        <div className="mo-header-actions">
          <Link to={STAFF_LOGIN} className="mo-header-login">تسجيل الدخول</Link>
          <Link to="/register" className="mo-button mo-primary mo-header-register">سجّل مدرستك</Link>
          <button
            ref={menuButton}
            type="button"
            className="mo-menu-button"
            aria-label={menuOpen ? "إغلاق القائمة" : "فتح القائمة"}
            aria-expanded={menuOpen}
            aria-controls="mo-mobile-nav"
            onClick={() => setMenuOpen((open) => !open)}
          >
            {menuOpen ? <X aria-hidden size={22} /> : <Menu aria-hidden size={22} />}
          </button>
        </div>
      </div>
      <nav id="mo-mobile-nav" className="mo-mobile-nav" aria-label="التنقل على الجوال" hidden={!menuOpen}>
        {NAVIGATION.map(({ href, label }) => (
          <a key={href} href={href} onClick={() => setMenuOpen(false)}>
            {label}<ArrowLeft aria-hidden size={17} />
          </a>
        ))}
        <Link to="/register" onClick={() => setMenuOpen(false)}>
          سجّل مدرستك<ArrowLeft aria-hidden size={17} />
        </Link>
      </nav>
    </header>
  );
}

function Hero() {
  return (
    <section className="mo-hero" aria-labelledby="mo-title">
      <div className="mo-container mo-hero-grid">
        <div className="mo-hero-copy">
          <p className="mo-kicker"><span /> منصة المواظبة والمتابعة الطلابية</p>
          <h1 id="mo-title">كل يوم دراسي،<br /><em>أوضح للجميع.</em></h1>
          <p className="mo-hero-lead">
            من تحضير الحصص إلى خروج الطالب، تابع الحضور والغياب والاستئذانات، وأبقِ المدرسة والأسرة على اطلاع من مكان واحد.
          </p>
          <div className="mo-actions">
            <Link to="/register" className="mo-button mo-primary">سجّل مدرستك <ArrowLeft aria-hidden size={20} /></Link>
            <a href="#families" className="mo-button mo-outline"><UsersRound aria-hidden size={19} /> أنا ولي أمر</a>
          </div>
        </div>
        <figure className="mo-hero-figure">
          <img src={schoolDay} width="1448" height="1086" fetchPriority="high" alt="موظفان في مدرسة يراجعان العمل اليومي على جهاز لوحي" />
          <figcaption className="mo-photo-card">
            <span className="mo-photo-icon"><ClipboardCheck aria-hidden size={24} /></span>
            <span><strong>متابعة اليوم الدراسي</strong><small>التحضير · الغياب · الاستئذان</small></span>
          </figcaption>
        </figure>
      </div>
    </section>
  );
}

function AudienceLinks() {
  return (
    <nav className="mo-container mo-audiences" aria-label="ابدأ حسب دورك">
      <Link to="/register">
        <span className="mo-audience-icon"><Building2 aria-hidden size={22} /></span>
        <span><strong>لإدارة المدرسة</strong><small>سجّل مدرستك وابدأ الإعداد</small></span>
        <ArrowLeft aria-hidden size={18} />
      </Link>
      <Link to={STAFF_LOGIN}>
        <span className="mo-audience-icon"><GraduationCap aria-hidden size={23} /></span>
        <span><strong>للمعلمين والموظفين</strong><small>ادخل إلى مساحة عمل مدرستك</small></span>
        <ArrowLeft aria-hidden size={18} />
      </Link>
      <a href="#families">
        <span className="mo-audience-icon"><UsersRound aria-hidden size={22} /></span>
        <span><strong>لأولياء الأمور</strong><small>تعرّف على التسجيل ومتابعة الأبناء</small></span>
        <ArrowLeft aria-hidden size={18} />
      </a>
    </nav>
  );
}

function Capabilities() {
  return (
    <section id="capabilities" className="mo-section mo-container" aria-labelledby="mo-capabilities-title">
      <div className="mo-section-heading">
        <p className="mo-kicker"><span /> مزايا المنصة</p>
        <h2 id="mo-capabilities-title">من تسجيل الحضور إلى اتخاذ الإجراء.</h2>
        <p>مساحة واحدة تساعد كل فريق في المدرسة على متابعة مهامه، باختلاف أدوارهم وصلاحياتهم.</p>
      </div>
      <div className="mo-capability-grid">
        {CAPABILITIES.map(({ icon: Icon, title, description }) => (
          <article key={title} className="mo-capability">
            <span className="mo-feature-icon"><Icon aria-hidden size={23} /></span>
            <h3>{title}</h3>
            <p>{description}</p>
          </article>
        ))}
      </div>
    <nav className="mo-capability-grid mt-6" aria-label="تفاصيل مزايا المنصة">
        {PUBLIC_FEATURES.map(({ path, label }) => (
          <Link key={path} className="mo-capability" to={path}>{label}</Link>
        ))}
      </nav>
      </section>
  );
}

function FamilyPreview() {
  return (
    <figure className="mo-family-preview" aria-label="مثال توضيحي لبوابة ولي الأمر">
      <div className="mo-preview-header">
        <span className="mo-feature-icon"><UsersRound aria-hidden size={22} /></span>
        <div><strong>بوابة ولي الأمر</strong><small>أبنائي</small></div>
        <span className="mo-preview-label">عرض توضيحي</span>
      </div>
      <div className="mo-preview-person">
        <span className="mo-avatar" aria-hidden>ل</span>
        <div><strong>ليان أحمد</strong><small>مدرسة الأفق</small></div>
        <span className="mo-preview-status">حاضرة</span>
      </div>
      <div className="mo-preview-person">
        <span className="mo-avatar mo-avatar-warm" aria-hidden>ع</span>
        <div><strong>عمر أحمد</strong><small>مدرسة النور</small></div>
        <span className="mo-preview-status mo-preview-warm">غياب كامل</span>
      </div>
      <figcaption className="mo-preview-notice">
        <BellRing aria-hidden size={20} />
        <span><strong>تحديث طلب عذر عمر</strong><small>اعتمدت المدرسة الطلب</small></span>
        <Check aria-hidden size={17} />
      </figcaption>
    </figure>
  );
}

function Families() {
  return (
    <section id="families" className="mo-family" aria-labelledby="mo-family-title">
      <div className="mo-container mo-family-grid">
        <div>
          <p className="mo-kicker"><span /> بوابة ولي الأمر</p>
          <h2 id="mo-family-title">مواظبة أبنائك،<br />في حساب واحد.</h2>
          <p className="mo-family-lead">
            تابع حضور أبنائك عبر مدارسهم، وقدّم عذرًا للغياب الكامل أو اطلب مراجعة تسجيل الحضور وفق الصلاحيات المعتمدة من المدرسة.
          </p>
          <ul className="mo-family-list">
            <li><Check aria-hidden size={19} /> تصفية «طلباتي» حسب الابن أو المدرسة</li>
            <li><Check aria-hidden size={19} /> تنبيه يفتح الطلب نفسه ويعرض رد المدرسة</li>
          </ul>
          <Link to={PARENT_LOGIN} className="mo-button mo-on-dark"><LogIn aria-hidden size={19} /> دخول ولي الأمر</Link>
          <p className="mo-family-hint"><strong>لأول مرة؟</strong> اطلب رابط التسجيل من المدرسة، ثم فعّل حسابك بعد موافقتها.</p>
        </div>
        <FamilyPreview />
      </div>
    </section>
  );
}

function SchoolJourney() {
  return (
    <section id="journey" className="mo-section mo-container" aria-labelledby="mo-journey-title">
      <div className="mo-section-heading mo-journey-heading">
        <div>
          <p className="mo-kicker"><span /> بدء تشغيل المدرسة</p>
          <h2 id="mo-journey-title">جهّز مدرستك في ثلاث خطوات.</h2>
        </div>
        <a className="mo-text-link" href="#plans">استعرض الباقات <ArrowLeft aria-hidden size={18} /></a>
      </div>
      <ol className="mo-steps">
        {SCHOOL_STEPS.map(({ title, description }, index) => (
          <li key={title}>
            <span className="mo-step-number" aria-hidden>{String(index + 1).padStart(2, "0")}</span>
            <h3>{title}</h3>
            <p>{description}</p>
          </li>
        ))}
      </ol>
    </section>
  );
}

function PlanCard({ plan }: { plan: PublicPlan }) {
  const free = Number(plan.price_amount) === 0;
  const duration = formatPlanDuration(plan.duration_value, plan.duration_unit);
  const limits = [
    { value: plan.entitlements.MAX_STUDENTS, label: "طالب" },
    { value: plan.entitlements.MAX_STAFF, label: "موظف" },
    { value: plan.entitlements.MAX_DEVICES, label: "جهاز حضور" },
  ];
  const applicationLabel = free
    ? "ابدأ مجانًا"
    : plan.trial_days > 0
      ? "ابدأ التجربة"
      : "ابدأ التسجيل";
  return (
    <article className="mo-plan">
      <h3>{plan.name}</h3>
      <div className="mo-price">
        <strong>{free ? "مجانية" : Number(plan.price_amount).toLocaleString("ar-SA")}</strong>
        {!free && <span>{plan.currency === "SAR" ? "ر.س" : plan.currency}</span>}
      </div>
      <div className="mo-plan-meta">
        <span><Clock3 aria-hidden size={15} /> مدة الباقة: {duration}</span>
        {!free && plan.trial_days > 0 && <span>مدة التجربة: {formatPlanDuration(plan.trial_days, "DAYS")}</span>}
        {plan.one_time_per_school && <span>مرة واحدة لكل مدرسة</span>}
      </div>
      {plan.description && <p>{plan.description}</p>}
      <ul className="mo-plan-limits">
        {limits.map(({ value, label }) => typeof value === "number" && value > 0 && (
          <li key={label}><Check aria-hidden size={17} /> حتى {value.toLocaleString("ar-SA")} {label}</li>
        ))}
      </ul>
      {plan.can_self_register ? (
        <Link to={`/register?plan=${plan.id}`} className="mo-button mo-primary">{applicationLabel}<ArrowLeft aria-hidden size={18} /></Link>
      ) : (
        <a
          href={supportWhatsAppUrl(`السلام عليكم، أرغب في الاشتراك في ${plan.name} لمنصة المواظبة XMANSX.`)}
          target="_blank"
          rel="noreferrer"
          className="mo-button mo-outline"
        >
          اطلب هذه الباقة <ArrowLeft aria-hidden size={18} />
        </a>
      )}
    </article>
  );
}

function PublicPlans() {
  const plans = useQuery({
    queryKey: ["public-plans"],
    queryFn: ({ signal }) => getPublicPlans(signal),
    staleTime: 5 * 60_000,
  });
  return (
    <section id="plans" className="mo-section mo-plans" aria-labelledby="mo-plans-title">
      <div className="mo-container">
        <div className="mo-section-heading">
          <p className="mo-kicker"><span /> الباقات والاشتراك</p>
          <h2 id="mo-plans-title">اختر الباقة المناسبة لمدرستك.</h2>
          <p>قارن مدة الباقات وحدودها، وابدأ التسجيل مباشرةً حيث يكون متاحًا.</p>
        </div>
        {plans.isPending ? (
          <p className="mo-plan-feedback" role="status">جارٍ تحميل الباقات…</p>
        ) : plans.isError ? (
          <div className="mo-plan-feedback">
            <p role="alert">تعذّر تحميل الباقات الآن.</p>
            <button type="button" className="mo-button mo-outline" onClick={() => void plans.refetch()}>
              <RefreshCw aria-hidden size={17} /> إعادة المحاولة
            </button>
          </div>
        ) : plans.data.length > 0 ? (
          <div className="mo-plan-grid">{plans.data.map((plan) => <PlanCard key={plan.id} plan={plan} />)}</div>
        ) : (
          <div className="mo-plan-feedback">
            <p>لا توجد باقات معلنة حاليًا.</p>
            <a href={CONTACT_URL} target="_blank" rel="noreferrer" className="mo-button mo-outline">استفسر عن الاشتراك</a>
          </div>
        )}
      </div>
    </section>
  );
}

function FrequentlyAskedQuestions() {
  return (
    <section id="questions" className="mo-section mo-container mo-faq" aria-labelledby="mo-faq-title">
      <div className="mo-section-heading">
        <h2 id="mo-faq-title">الأسئلة الشائعة</h2>
        <p>عن تسجيل المدارس، تفعيل حساب ولي الأمر، واستخدام المنصة.</p>
        <a href={CONTACT_URL} target="_blank" rel="noreferrer" className="mo-text-link">
          <MessageCircle aria-hidden size={19} /> تواصل معنا عبر واتساب
        </a>
      </div>
      <div className="mo-faq-list">
        {QUESTIONS.map(({ question, answer }) => (
          <details key={question}>
            <summary>{question}<ChevronDown aria-hidden size={20} /></summary>
            <p>{answer}</p>
          </details>
        ))}
      </div>
    </section>
  );
}

export function LandingPage() {
  return (
    <div className="mo-landing" dir="rtl">
      <a className="skip-link" href="#landing-content">الانتقال إلى المحتوى</a>
      <LandingHeader />
      <main id="landing-content" tabIndex={-1}>
        <Hero />
        <AudienceLinks />
        <Capabilities />
        <Families />
        <SchoolJourney />
        <PublicPlans />
        <FrequentlyAskedQuestions />
      </main>
      <footer className="mo-footer">
        <div className="mo-container mo-footer-inner">
          <Brand />
          <span className="mo-footer-note"><ShieldCheck aria-hidden size={17} /> صلاحيات حسب الدور والمدرسة</span>
          <nav aria-label="روابط التذييل">
            <Link to={STAFF_LOGIN}>تسجيل الدخول</Link>
            <a href="#families">بوابة ولي الأمر</a>
            <a href={CONTACT_URL} target="_blank" rel="noreferrer">تواصل معنا</a>
          </nav>
        </div>
      </footer>
    </div>
  );
}
