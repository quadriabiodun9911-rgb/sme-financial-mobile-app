/**
 * The marketing front door — shown to any visitor who hits the site with no
 * locally-saved account profile (see OptimizedContexts.tsx: currentScreen
 * starts here, but a restored session overrides it via routeAfterAuth()
 * before this ever renders, so a returning logged-in user never sees it).
 * Everything below routes into the existing LoginScreen — this screen owns
 * no auth logic of its own, only the pitch and the two doors into it
 * ("Log In" / "Sign Up"), plus a third into the lender join flow.
 *
 * Deliberately no fabricated trust logos ("Powered by X", partner/bureau
 * badges) — Quad360 has no such partners yet. The trust chips here are the
 * same honest ones LoginScreen's split-setup panel already uses.
 *
 * Display type (Fraunces) and body type (Plus Jakarta Sans) are loaded via
 * useFonts scoped to this screen only, not App.tsx's root bootstrap — every
 * other screen keeps the system font untouched, and a visitor never waits
 * on a font-load gate: styles fall back to the system font instantly and
 * upgrade in place the moment the custom fonts finish loading (normal
 * FOUT behavior), so there's no blank-screen flash on the one screen SEO
 * and first impressions actually ride on.
 */
import React from 'react';
import { View, Text, StyleSheet, ScrollView, SafeAreaView, TouchableOpacity, Image, useWindowDimensions, Platform, Linking } from 'react-native';
import { useFonts } from 'expo-font';
import { Fraunces_600SemiBold, Fraunces_700Bold, Fraunces_600SemiBold_Italic } from '@expo-google-fonts/fraunces';
import {
    PlusJakartaSans_400Regular, PlusJakartaSans_500Medium, PlusJakartaSans_600SemiBold,
    PlusJakartaSans_700Bold, PlusJakartaSans_800ExtraBold,
} from '@expo-google-fonts/plus-jakarta-sans';
import { useApp } from '../contexts/AppContext';
import { Colors } from '../theme/colors';
import { Radius, Shadow, Spacing } from '../theme/tokens';
import Icon, { IconName } from '../components/ui/Icon';
import QuickHealthCheckWidget from '../components/QuickHealthCheckWidget';
import { t, TranslationKey } from '../utils/i18n';

// Feather icons (via Icon.tsx), not emoji -- emoji renders inconsistently
// across OS/browser combinations and reads as an unpolished, hobbyist
// choice on a marketing page. Same icon set the rest of the app uses.
const JOURNEY_STEPS: { icon: IconName; titleKey: TranslationKey; desc: string; loopDesc: string }[] = [
    { icon: 'edit-3', titleKey: 'journeyDataTitle', desc: 'Sales, expenses, invoices, payments, and cash flows — the everyday record of the business.', loopDesc: 'The everyday record of the business.' },
    { icon: 'search', titleKey: 'journeyDiagnoseTitle', desc: "What's actually driving a number — the real root cause, not just that it moved.", loopDesc: 'The real root cause, not just that it moved.' },
    { icon: 'activity', titleKey: 'sectionUnderstand', desc: "The true state of the business today — profit, cash flow, who owes you, what's slipping.", loopDesc: 'The true state of the business today.' },
    { icon: 'compass', titleKey: 'sectionAnticipate', desc: 'Where cash, risk, and growth are headed before they become a problem.', loopDesc: 'Where cash and risk are headed next.' },
    { icon: 'git-branch', titleKey: 'sectionDecide', desc: 'What to do next, and what happens if you do it — checked before you commit.', loopDesc: 'What happens if you do it — checked first.' },
    { icon: 'play', titleKey: 'journeyActTitle', desc: 'Put the decision into practice — a budget, a goal, a change to how the business runs.', loopDesc: 'Put the decision into practice.' },
    { icon: 'trending-up', titleKey: 'journeyImproveTitle', desc: "Track whether it actually worked, and adjust the plan when it didn't.", loopDesc: 'Track whether it actually worked.' },
    { icon: 'dollar-sign', titleKey: 'sectionFund', desc: 'Financing matched to what the business can now prove, not what it asks for.', loopDesc: 'Financing matched to what you can prove.' },
];

// One tool working off one shared ledger, not eight disconnected screens --
// a representative slice of what's actually in the app, not the full
// feature list (Goals/Insights/Advisor/Scoreboard etc. all left out
// deliberately so this stays scannable).
const FEATURE_ITEMS: { icon: IconName; titleKey: TranslationKey; desc: string }[] = [
    { icon: 'droplet', titleKey: 'cashFlowAndRunwayFeatureTitle', desc: 'Real-time runway, a 13-week forecast, and stress-testing against inflation or FX shocks.' },
    { icon: 'package', titleKey: 'navInventory', desc: 'FIFO costing, batch and expiry tracking, and reorder intelligence.' },
    { icon: 'file-text', titleKey: 'invoicingAndCollectionsFeatureTitle', desc: 'Automatic aging and a live who-owes-you dashboard.' },
    { icon: 'users', titleKey: 'navPayroll', desc: 'Scheduled runs, reminders, and labor-cost intelligence.' },
    { icon: 'sliders', titleKey: 'budgetingAndForecastingFeatureTitle', desc: 'Rolling forecasts, a budget health score, and what-if scenarios.' },
    { icon: 'credit-card', titleKey: 'creditWorthinessFeatureTitle', desc: "The Five C's of Credit, computed from real activity." },
    { icon: 'search', titleKey: 'financingMarketplaceTitle', desc: 'Matched to lenders who actually fit — not one blind application.' },
    { icon: 'smartphone', titleKey: 'quickCaptureFeatureTitle', desc: 'WhatsApp, voice notes, or a receipt photo — no typing required.' },
    { icon: 'shield', titleKey: 'navMarginWatch', desc: 'Supplier price pressure, FX purchase impact, and hidden growth risk — surfaced before inflation quietly erodes your margin.' },
];

const LENDER_STEPS: { icon: IconName; titleKey: TranslationKey; desc: string }[] = [
    { icon: 'compass', titleKey: 'lenderStepDiscoverTitle', desc: 'Publish your financing products directly — reach businesses actively seeking relevant capital.' },
    { icon: 'target', titleKey: 'lenderStepMatchTitle', desc: "Only see businesses that fit your criteria, not every applicant with every loan you don't offer." },
    { icon: 'bar-chart-2', titleKey: 'lenderStepAssessTitle', desc: 'A structured readiness profile per business — revenue, DSCR, history — before you ever open a file.' },
    { icon: 'radio', titleKey: 'lenderStepMonitorTitle', desc: "Ongoing status on what you've funded — a status, a trend, and what's flagged, for consenting borrowers." },
];

// What a funded loan actually gets once it's live, beyond the four
// discover/match/assess/monitor steps above -- the newest, most concrete
// answer to "then what happens" a lender asks after Monitor.
const POST_FINANCING_POINTS: string[] = [
    "Alerts when a funded business's risk status genuinely worsens — not silence until a missed payment",
    'Portfolio concentration by borrower and purpose, so no single business quietly becomes too much of the book',
    'Real economic-impact tracking — repayment outcomes and revenue growth since funding, across the portfolio',
];

const LOOP_RADIUS = 210;
const LOOP_SIZE = LOOP_RADIUS * 2 + 140;

export default function LandingScreen() {
    const { navigate, enterLenderDemo, language } = useApp() as ReturnType<typeof useApp>;
    const { width } = useWindowDimensions();
    const isWide = Platform.OS === 'web' && width >= 900;
    // Logo + "Blog" + "Contact" + "Log In" + "Sign Up" don't all fit on a
    // phone-width nav row, and this row never wraps — "Sign Up" was getting
    // clipped off the right edge with no way to scroll to it. Blog/Contact
    // are already reachable from the footer, so drop them from the header
    // below this width instead of shrinking everything to illegibility.
    const isNarrow = width < 480;

    // Falls back to the system font instantly (fontsLoaded false on first
    // paint) and upgrades in place once these finish -- see this file's own
    // header comment for why there's no loading gate here.
    const [fontsLoaded] = useFonts({
        Fraunces_600SemiBold, Fraunces_700Bold, Fraunces_600SemiBold_Italic,
        PlusJakartaSans_400Regular, PlusJakartaSans_500Medium, PlusJakartaSans_600SemiBold,
        PlusJakartaSans_700Bold, PlusJakartaSans_800ExtraBold,
    });
    const display = (weight: 'semibold' | 'bold' | 'italic') => fontsLoaded
        ? { fontFamily: weight === 'bold' ? 'Fraunces_700Bold' : weight === 'italic' ? 'Fraunces_600SemiBold_Italic' : 'Fraunces_600SemiBold' }
        : undefined;
    const body = (weight: 'regular' | 'medium' | 'semibold' | 'bold' | 'extrabold') => fontsLoaded
        ? { fontFamily: `PlusJakartaSans_${weight === 'regular' ? '400Regular' : weight === 'medium' ? '500Medium' : weight === 'semibold' ? '600SemiBold' : weight === 'bold' ? '700Bold' : '800ExtraBold'}` }
        : undefined;

    const goLogin = () => navigate('login', { mode: 'owner-login' });
    // seed carries the Quick Health Check widget's three typed numbers
    // through to signup (see LoginScreen's handleSetup + quickHealthCheck's
    // buildQuickCheckSeedTransactions) so that 60-second "aha" moment
    // doesn't reset to a blank account the instant someone signs up.
    const goSignup = (seed?: { lastMonthRevenue: number; monthlyExpenses: number; cashInBank: number }) =>
        navigate('login', { mode: 'owner-setup', quickCheckSeed: seed });
    const goDemo = () => navigate('login', { mode: 'demo-pick' });
    const goLender = () => navigate('login', { mode: 'join-lender' });
    const goLenderDemo = () => enterLenderDemo();
    const goContact = () => navigate('contact');
    const goBlog = () => navigate('blog');
    const goGuide = () => navigate('getting-started');

    return (
        <SafeAreaView style={s.safe}>
            <ScrollView contentContainerStyle={s.scroll}>
                <View style={s.nav}>
                    <View style={s.brandRow}>
                        <Image source={require('../../assets/icon.png')} style={s.navLogo} />
                        <Text style={[s.navBrand, display('bold')]}>Quad360</Text>
                    </View>
                    <View style={s.navActions}>
                        {!isNarrow && (
                            <>
                                <TouchableOpacity onPress={goGuide} style={s.navContactBtn}>
                                    <Text style={[s.navContactText, body('semibold')]}>{t(language, 'howItWorksLabel')}</Text>
                                </TouchableOpacity>
                                <TouchableOpacity onPress={goBlog} style={s.navContactBtn}>
                                    <Text style={[s.navContactText, body('semibold')]}>{t(language, 'blogTitle')}</Text>
                                </TouchableOpacity>
                                <TouchableOpacity onPress={goContact} style={s.navContactBtn}>
                                    <Text style={[s.navContactText, body('semibold')]}>{t(language, 'contactNavLabel')}</Text>
                                </TouchableOpacity>
                            </>
                        )}
                        <TouchableOpacity onPress={goLogin} style={s.navLoginBtn}>
                            <Text style={[s.navLoginText, body('semibold')]}>{t(language, 'navLoginBtn')}</Text>
                        </TouchableOpacity>
                        <TouchableOpacity onPress={() => goSignup()} style={s.navSignupBtn}>
                            <Text style={[s.navSignupText, body('bold')]}>{t(language, 'navSignupBtn')}</Text>
                        </TouchableOpacity>
                    </View>
                </View>

                <View style={[s.hero, isWide && s.heroWide]}>
                    <Text style={[s.eyebrow, body('bold')]}>{t(language, 'heroEyebrowLabel')}</Text>
                    <Text style={[s.headline, isWide && s.headlineWide, display('bold')]}>
                        {t(language, 'heroHeadlineStopGuessing')}{'\n'}<Text style={[s.headlineAccent, display('italic')]}>{t(language, 'heroHeadlineStartUnderstanding')}</Text>
                    </Text>
                    <Text style={[s.subhead, isWide && s.subheadWide, body('regular')]}>
                        Most small business owners know their daily sales and expenses — but still can't answer
                        "am I actually profitable" or "how much cash runway do I have." Quad360 turns your
                        transactions into a Business Health Score, cash runway estimate, and real financial
                        statements, with built-in POS and inventory tracking that keep working offline.
                    </Text>

                    <View style={s.widgetWrap}>
                        <QuickHealthCheckWidget onWantFullPicture={goSignup} onTryDemo={goDemo} isWide={isWide} />
                    </View>

                    <Text style={[s.northStar, isWide && s.northStarWide, body('bold')]}>
                        Built for owners with no accountant, no finance team and no always-on internet — who want to see trouble coming, get advice they can trust, and grow stronger before they need a loan.
                    </Text>

                    <View style={s.ctaRow}>
                        <TouchableOpacity onPress={() => goSignup()} style={s.ctaBtn}>
                            <Text style={[s.ctaText, body('extrabold')]}>{t(language, 'getStartedFreeBtn')}</Text>
                        </TouchableOpacity>
                        <TouchableOpacity onPress={goDemo} style={s.demoBtn}>
                            <Text style={[s.demoText, body('bold')]}>{t(language, 'tryGuestModeBtn')}</Text>
                        </TouchableOpacity>
                    </View>

                    <View style={s.trustRow}>
                        {/* Real, verifiable, as of this launch -- not a
                            fabricated "As Seen On" logo wall. Same honesty
                            standard as the rest of this trust row: only
                            claims that are true today and link to proof. */}
                        <TouchableOpacity
                            style={[s.trustChip, s.trustChipPh]}
                            onPress={() => Linking.openURL('https://www.producthunt.com/products/quad360')}
                        >
                            <Icon name="award" size={12} color="#DA552F" />
                            <Text style={[s.trustChipText, body('semibold')]}>{t(language, 'liveOnProductHuntChip')}</Text>
                        </TouchableOpacity>
                        <View style={s.trustChip}><Text style={[s.trustChipText, body('semibold')]}>{t(language, 'builtForSmesChip')}</Text></View>
                        {/* Tappable, not just a claim -- "trust me" chips are
                            worth nothing to an owner deciding whether to hand
                            over real financial data; a one-tap link to the
                            actual privacy policy at the exact moment they're
                            weighing that decision is worth something. */}
                        <TouchableOpacity style={s.trustChip} onPress={() => navigate('privacy-policy')}>
                            <Text style={[s.trustChipText, body('semibold')]}>{t(language, 'dataStaysPrivateChip')}</Text>
                        </TouchableOpacity>
                    </View>

                    {/* HERO PRODUCT SHOT — a real, live screenshot (Dashboard,
                        sample data), not a mockup or illustration. Previously
                        this entire page made its case in text alone with not
                        a single screenshot of the actual SME-facing product
                        (only the lender section below had one) -- a sales
                        page for software that never shows the software is
                        the single biggest credibility gap it can have. Full-
                        width below the CTA rather than beside the headline
                        text -- a prior attempt at image-beside-text here was
                        tried and reverted (see heroWide's own comment) for
                        reading as less professional; this avoids that by
                        never competing with the headline for the same row. */}
                    <View style={s.heroShotWrap}>
                        <View style={s.heroShotFrame}>
                            <Image
                                source={require('../../assets/landing-dashboard-hero.png')}
                                style={s.heroShotImage}
                                resizeMode="cover"
                            />
                        </View>
                        <Text style={[s.heroShotCaption, body('regular')]}>{t(language, 'heroShotCaption')}</Text>
                    </View>
                </View>

                {/* POSITIONING CARD — a single, self-contained "what is this"
                    statement distilling the hero and the journey loop below
                    into one sentence pair. Deliberately a dark card breaking
                    from the page's light theme (same dark palette
                    theme/colors.ts already defines) so it reads as a pull
                    quote, not another content section competing with the
                    hero's own headline. */}
                <View style={[s.positioningCard, isWide && s.positioningCardWide]}>
                    <Text style={[s.positioningEyebrow, body('extrabold')]}>QUAD360</Text>
                    <Text style={[s.positioningHeadline, isWide && s.positioningHeadlineWide, display('bold')]}>
                        {t(language, 'positioningHeadline')}
                    </Text>
                    <Text style={[s.positioningBody, body('regular')]}>
                        Quad360 diagnoses your business's financial health, flags risk before it hits, and gives you
                        advice grounded in your own numbers — not a generic chatbot answer. It's built to help you
                        grow and strengthen your business internally first; financing only enters the picture once
                        your numbers say you're actually ready, and exploring it is your choice, not our incentive.
                        Built-in POS and ingredient-level inventory tracking work offline-first, for SMEs across
                        Nigeria and Africa who don't have a dedicated finance team or steady internet.
                    </Text>
                </View>

                {/* SEE IT IN ACTION — three more real screenshots (sample
                    data), each paired with the specific thing it answers
                    rather than a generic "powerful features" caption. This
                    is the proof behind the hero shot and the positioning
                    card's claims above -- a reader who's skeptical of
                    "diagnoses your business's financial health" can see the
                    actual diagnosis, not just the claim. */}
                <View style={s.showcaseSection}>
                    <Text style={[s.sectionEyebrow, body('bold')]}>{t(language, 'seeItInActionEyebrow')}</Text>
                    <Text style={[s.sectionTitle, display('semibold')]}>{t(language, 'notADashboardTitle')}</Text>
                    <Text style={[s.sectionSubtitle, body('regular')]}>Every screen below is the real app, with sample data — nothing staged for this page.</Text>
                    <View style={[s.showcaseGrid, isWide && s.showcaseGridWide]}>
                        {([
                            { src: require('../../assets/landing-health-report.png'), titleKey: 'businessHealthReportTitle' as TranslationKey, desc: "What's actually driving your score, in plain language — not just a number." },
                            { src: require('../../assets/landing-pos-preview.png'), titleKey: 'builtInPosTitle' as TranslationKey, desc: 'Ring up a sale and your books update themselves — no second entry, no reconciling later.' },
                            { src: require('../../assets/landing-balance-sheet.png'), titleKey: 'realFinancialStatementsTitle' as TranslationKey, desc: 'A proper Balance Sheet, generated from your transactions — not a spreadsheet you build by hand.' },
                        ]).map(item => (
                            <View key={item.titleKey} style={[s.showcaseCard, isWide && s.showcaseCardWide]}>
                                <View style={s.showcaseFrame}>
                                    <Image source={item.src} style={s.showcaseImage} resizeMode="cover" />
                                </View>
                                <Text style={[s.showcaseTitle, display('semibold')]}>{t(language, item.titleKey)}</Text>
                                <Text style={[s.showcaseDesc, body('regular')]}>{item.desc}</Text>
                            </View>
                        ))}
                    </View>
                </View>

                <View style={s.bridgeSection}>
                    <View style={[s.bridgeInner, isWide && s.bridgeInnerWide]}>
                        <Text style={[s.bridgeProblem, display('semibold')]}>
                            SMEs generate financial activity every day — sales, expenses, payments, invoices and
                            cash flows — but that activity rarely becomes a clear, trusted picture of the health,
                            capacity and readiness of the business.
                        </Text>
                        <Text style={[s.sectionTitle, display('semibold')]}>{t(language, 'turnActivityIntoEvidenceTitle')}</Text>
                        <View style={[s.bridgeFlow, isWide && s.bridgeFlowWide]}>
                            {(['recordedActivityStep', 'financialHistoryStep', 'financialHealthScoreStep', 'financingReadinessStep', 'financingOpportunitiesStep'] as TranslationKey[]).map((stepKey, i, arr) => (
                                <React.Fragment key={stepKey}>
                                    <View style={s.bridgeStep}><Text style={[s.bridgeStepText, body('bold')]}>{t(language, stepKey)}</Text></View>
                                    {i < arr.length - 1 && <Text style={s.bridgeArrow}>{isWide ? '→' : '↓'}</Text>}
                                </React.Fragment>
                            ))}
                        </View>
                        <Text style={[s.bridgeExplainer, body('regular')]}>
                            A business doesn't become financing-ready simply because it needs money. It becomes
                            financing-ready when it can demonstrate the financial capacity to support it — that's
                            what every step above builds toward.
                        </Text>
                    </View>
                </View>

                <View style={s.journeySection}>
                    <Text style={[s.sectionEyebrow, body('bold')]}>{t(language, 'yourCoreJourneyEyebrow')}</Text>
                    <Text style={[s.sectionTitle, display('semibold')]}>{t(language, 'oneContinuousLoopTitle')}</Text>
                    <Text style={[s.sectionSubtitle, body('regular')]}>Most SME apps stop at recording what happened. Quad360 carries it all the way to capital — then folds what happens next back into the record.</Text>

                    {isWide ? (
                        <View style={s.loopWrap}>
                            <View style={s.loopRing}>
                                <View style={s.loopCenter}>
                                    <Image source={require('../../assets/icon.png')} style={s.loopCenterLogo} />
                                    <Text style={[s.loopCenterLabel, display('semibold')]}>{t(language, 'theLoopLabel')}</Text>
                                </View>
                                {JOURNEY_STEPS.map((step, i) => {
                                    const angle = -90 + i * 45;
                                    return (
                                        <View
                                            key={step.titleKey}
                                            style={[
                                                s.loopNode,
                                                { transform: [{ rotate: `${angle}deg` }, { translateY: -LOOP_RADIUS }, { rotate: `${-angle}deg` }] },
                                            ]}
                                        >
                                            <View style={s.loopNodeDot}>
                                                <Icon name={step.icon} size={18} color={Colors.primary} />
                                            </View>
                                            <Text style={[s.loopNodeTitle, display('semibold')]}>{t(language, step.titleKey)}</Text>
                                            <Text style={[s.loopNodeDesc, body('regular')]}>{step.loopDesc}</Text>
                                        </View>
                                    );
                                })}
                            </View>
                        </View>
                    ) : (
                        <View style={s.journeyRow}>
                            {JOURNEY_STEPS.map(step => (
                                <View key={step.titleKey} style={s.journeyCard}>
                                    <View style={s.stepIconBadge}>
                                        <Icon name={step.icon} size={20} color={Colors.primary} />
                                    </View>
                                    <Text style={[s.journeyTitle, display('semibold')]}>{t(language, step.titleKey)}</Text>
                                    <Text style={[s.journeyDesc, body('regular')]}>{step.desc}</Text>
                                </View>
                            ))}
                        </View>
                    )}
                </View>

                <View style={s.featureSection}>
                    <Text style={[s.sectionEyebrow, body('bold')]}>{t(language, 'whatsInsideEyebrow')}</Text>
                    <Text style={[s.sectionTitle, display('semibold')]}>{t(language, 'builtForHowSmeRunsTitle')}</Text>
                    <Text style={[s.sectionSubtitle, body('regular')]}>{FEATURE_ITEMS.length} tools working off one shared ledger, not {FEATURE_ITEMS.length} disconnected apps that each need their own login.</Text>
                    <View style={[s.featureGrid, isWide && s.featureGridWide]}>
                        {FEATURE_ITEMS.map(item => (
                            <View key={item.titleKey} style={[s.featureCard, isWide && s.featureCardWide]}>
                                <View style={s.stepIconBadge}>
                                    <Icon name={item.icon} size={18} color={Colors.primary} />
                                </View>
                                <Text style={[s.featureTitle, display('semibold')]}>{t(language, item.titleKey)}</Text>
                                <Text style={[s.featureDesc, body('regular')]}>{item.desc}</Text>
                            </View>
                        ))}
                    </View>
                </View>

                <View style={s.lenderSection}>
                    <View style={[s.lenderInner, isWide && s.lenderInnerWide]}>
                        <Text style={[s.lenderEyebrow, body('bold')]}>{t(language, 'forBanksMfbsFundsDfisEyebrow')}</Text>
                        <Text style={[s.lenderHeadline, isWide && s.lenderHeadlineWide, display('semibold')]}>
                            {t(language, 'lenderHeroHeadline')}
                        </Text>
                        <Text style={[s.lenderSubhead, body('regular')]}>
                            Quad360 helps financial institutions discover, match, assess, and monitor SMEs using
                            structured financial intelligence — a more informed pipeline from business activity to
                            financing, not a stack of blind applications.
                        </Text>

                        <View style={[s.lenderStepRow, isWide && s.lenderStepRowWide]}>
                            {LENDER_STEPS.map(step => (
                                <View key={step.titleKey} style={[s.lenderStepCard, isWide && s.lenderStepCardWide]}>
                                    <View style={s.lenderStepIconBadge}>
                                        <Icon name={step.icon} size={20} color={Colors.secondary} />
                                    </View>
                                    <Text style={[s.journeyTitle, display('semibold')]}>{t(language, step.titleKey)}</Text>
                                    <Text style={[s.journeyDesc, body('regular')]}>{step.desc}</Text>
                                </View>
                            ))}
                        </View>

                        <View style={[s.lenderCallout, isWide && s.lenderCalloutWide]}>
                            <Text style={[s.lenderCalloutTitle, display('semibold')]}>{t(language, 'relationshipDoesntEndTitle')}</Text>
                            {POST_FINANCING_POINTS.map(line => (
                                <View key={line} style={s.lenderCalloutRow}>
                                    <Icon name="check-circle" size={14} color={Colors.secondary} />
                                    <Text style={[s.lenderCalloutText, body('regular')]}>{line}</Text>
                                </View>
                            ))}
                        </View>

                        {/* Real product screenshot of the lender pipeline
                            (captured from the "Preview as Lender" demo mode
                            below, same honesty standard as the SME hero
                            screenshot above) -- not a mockup. */}
                        <View style={s.lenderPreviewFrame}>
                            <Image
                                source={require('../../assets/landing-lender-preview.png')}
                                style={s.lenderPreviewImage}
                                resizeMode="cover"
                            />
                        </View>
                        <Text style={[s.lenderPreviewCaption, body('regular')]}>{t(language, 'lenderPreviewCaption')}</Text>

                        <TouchableOpacity onPress={goLender} style={s.lenderCtaBtn}>
                            <Text style={[s.lenderCtaText, body('extrabold')]}>{t(language, 'joinAsLenderBtn')}</Text>
                        </TouchableOpacity>
                        <TouchableOpacity onPress={goLenderDemo}>
                            <Text style={[s.lenderDemoLink, body('bold')]}>{t(language, 'previewAsLenderDemoLink')}</Text>
                        </TouchableOpacity>
                        <Text style={[s.lenderDisclaimer, body('regular')]}>
                            Underwriting, credit policy, and approval decisions always remain entirely yours.
                        </Text>
                    </View>
                </View>

                {/* JOIN THE PILOT — a real call to action, not a waitlist
                    form: "joining the pilot" for an SME owner today means
                    signing up and using the diagnostic engine on their own
                    numbers, which is exactly what goSignup() already does.
                    No separate interest-capture flow to build or maintain
                    for this -- the honest version of "join the pilot" with
                    this app's current stage is just "sign up now, you're in
                    the first cohort." */}
                <View style={s.pilotSection}>
                    <View style={[s.pilotInner, isWide && s.pilotInnerWide]}>
                        <Text style={[s.pilotEyebrow, body('bold')]}>{t(language, 'earlyAccessEyebrow')}</Text>
                        <Text style={[s.pilotHeadline, isWide && s.pilotHeadlineWide, display('semibold')]}>
                            {t(language, 'onboardingPilotHeadline')}
                        </Text>
                        <Text style={[s.pilotSubhead, body('regular')]}>
                            Join now and you're using the same diagnostic engine every other business on Quad360
                            will — free, while we're in pilot, with your own numbers from day one.
                        </Text>

                        <View style={s.pilotPointsCol}>
                            {[
                                'Full access to the diagnosis, action plan, and readiness tracking — no waitlist',
                                'Your feedback directly shapes what gets built next',
                                'No cost and no obligation during the pilot period',
                            ].map(line => (
                                <View key={line} style={s.pilotPointRow}>
                                    <Icon name="check-circle" size={14} color={Colors.primary} />
                                    <Text style={[s.pilotPointText, body('regular')]}>{line}</Text>
                                </View>
                            ))}
                        </View>

                        <TouchableOpacity onPress={() => goSignup()} style={s.pilotCtaBtn}>
                            <Text style={[s.pilotCtaText, body('extrabold')]}>{t(language, 'joinThePilotBtn')}</Text>
                        </TouchableOpacity>
                    </View>
                </View>

                <View style={s.footer}>
                    <Text style={[s.footerText, body('regular')]}>Quad360 is built to help business owners and their teams understand their business, navigate its challenges, and enjoy the milestones along the way — from managing daily finance and solving problems, to improving performance, accessing opportunities, and growing with confidence.</Text>
                    <View style={s.footerLinks}>
                        <TouchableOpacity onPress={goGuide} style={s.footerContactLink}>
                            <Icon name="compass" size={13} color={Colors.primary} />
                            <Text style={[s.footerContactLinkText, body('bold')]}>{t(language, 'howItWorksLabel')} →</Text>
                        </TouchableOpacity>
                        <TouchableOpacity onPress={goBlog} style={s.footerContactLink}>
                            <Icon name="file-text" size={13} color={Colors.primary} />
                            <Text style={[s.footerContactLinkText, body('bold')]}>{t(language, 'blogTitle')} →</Text>
                        </TouchableOpacity>
                        <TouchableOpacity onPress={goContact} style={s.footerContactLink}>
                            <Icon name="message-circle" size={13} color={Colors.primary} />
                            <Text style={[s.footerContactLinkText, body('bold')]}>{t(language, 'contactUsTitle')} →</Text>
                        </TouchableOpacity>
                    </View>
                </View>
            </ScrollView>
        </SafeAreaView>
    );
}

const s = StyleSheet.create({
    safe: { flex: 1, backgroundColor: Colors.bg },
    scroll: { flexGrow: 1, paddingBottom: 48 },

    nav: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', rowGap: Spacing.sm, paddingHorizontal: Spacing.xl, paddingTop: Spacing.lg, paddingBottom: Spacing.md },
    brandRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
    navLogo: { width: 32, height: 32, borderRadius: Radius.sm },
    navBrand: { fontSize: 17, fontWeight: '800', color: Colors.textPrimary },
    navActions: { flexDirection: 'row', alignItems: 'center', gap: 10 },
    navContactBtn: { paddingHorizontal: 10, paddingVertical: 9 },
    navContactText: { fontSize: 13, fontWeight: '700', color: Colors.textSecondary },
    navLoginBtn: { paddingHorizontal: 16, paddingVertical: 9, borderRadius: Radius.pill, borderWidth: 1, borderColor: Colors.border },
    navLoginText: { fontSize: 13, fontWeight: '700', color: Colors.textPrimary },
    navSignupBtn: { paddingHorizontal: 16, paddingVertical: 9, borderRadius: Radius.pill, backgroundColor: Colors.primary },
    navSignupText: { fontSize: 13, fontWeight: '700', color: '#fff' },

    hero: { paddingHorizontal: Spacing.xl, paddingTop: Spacing.xxl, paddingBottom: Spacing.huge, alignItems: 'flex-start' },
    // Capped at 1180 and centered on the page (alignSelf + width: '100%'
    // lets the maxWidth clamp the actual box while alignSelf centers that
    // box in the ScrollView's full-bleed content area) -- on a real desktop
    // monitor (1920px+) the content area is far wider than any reasonable
    // reading-width column, so pinning it to the left edge via padding
    // alone (the prior approach) left a lopsided gap down the whole right
    // side. Text inside stays left-aligned (alignItems: 'flex-start' on
    // `hero` above) -- it's the column itself that's centered, not the copy
    // within it, which is the standard centered-hero pattern and keeps the
    // headline/subhead/CTAs readable left-to-right instead of centered text.
    heroWide: { paddingHorizontal: 64, maxWidth: 1180, width: '100%', alignSelf: 'center' },

    positioningCard: {
        marginHorizontal: Spacing.xl, marginBottom: Spacing.huge,
        backgroundColor: '#0a0e18', borderRadius: Radius.lg, padding: Spacing.xl,
        gap: Spacing.sm,
    },
    positioningCardWide: { marginHorizontal: 64, maxWidth: 1180, padding: Spacing.xxl },
    positioningEyebrow: { fontSize: 13, color: '#5b9bf5', letterSpacing: 1 },
    positioningHeadline: { fontSize: 26, fontWeight: '700', color: '#f8fafc', lineHeight: 33 },
    positioningHeadlineWide: { fontSize: 34, lineHeight: 42 },
    positioningBody: { fontSize: 15, color: '#c3cadb', lineHeight: 23, maxWidth: 640 },

    eyebrow: { fontSize: 11.5, fontWeight: '700', color: Colors.textMuted, letterSpacing: 0.6, marginBottom: 14 },
    headline: { fontSize: 34, fontWeight: '700', color: Colors.textPrimary, lineHeight: 42, marginBottom: 18 },
    headlineWide: { fontSize: 48, lineHeight: 56 },
    headlineAccent: { color: Colors.primary },
    subhead: { fontSize: 15.5, color: Colors.textSecondary, lineHeight: 23, marginBottom: 20, maxWidth: 560 },
    // Widened along with heroWide/headlineWide -- at the original 560 cap
    // these two lines stayed narrow even after the headline above them grew,
    // so the block still read as lopsided rather than filling the column.
    subheadWide: { maxWidth: 760 },
    widgetWrap: { width: '100%', alignItems: 'flex-start', marginBottom: Spacing.xxl },
    northStar: { fontSize: 15, fontWeight: '700', color: Colors.textPrimary, lineHeight: 22, marginBottom: 28, maxWidth: 560 },
    northStarWide: { fontSize: 16.5, lineHeight: 24, maxWidth: 760 },

    ctaRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 18, marginBottom: 24 },
    ctaBtn: { backgroundColor: Colors.primary, borderRadius: Radius.pill, paddingHorizontal: 26, paddingVertical: 15, ...Shadow.sm },
    ctaText: { color: '#fff', fontWeight: '800', fontSize: 15.5 },
    demoBtn: { paddingVertical: 15 },
    demoText: { color: Colors.primary, fontWeight: '700', fontSize: 14 },

    trustRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: Spacing.xxl },
    trustChip: { backgroundColor: Colors.surface, borderRadius: Radius.pill, paddingHorizontal: 12, paddingVertical: 6, borderWidth: 1, borderColor: Colors.border },
    trustChipPh: { flexDirection: 'row', alignItems: 'center', gap: 6, borderColor: '#DA552F40' },
    trustChipText: { fontSize: 11.5, color: Colors.textSecondary, fontWeight: '600' },

    // HERO PRODUCT SHOT -- a phone-proportioned frame (the screenshot's own
    // aspect ratio, 840x2000) rather than a generic 16:9 crop, so it reads
    // as "a real phone screen", not a cropped-to-fit illustration.
    heroShotWrap: { width: '100%', alignItems: 'center' },
    heroShotFrame: {
        width: '100%', maxWidth: 360, aspectRatio: 840 / 2000,
        borderRadius: 28, borderWidth: 6, borderColor: Colors.textPrimary,
        overflow: 'hidden', backgroundColor: Colors.surface, ...Shadow.lg, marginBottom: 12,
    },
    heroShotImage: { width: '100%', height: '100%' },
    heroShotCaption: { fontSize: 12, color: Colors.textMuted, textAlign: 'center' },

    showcaseSection: { paddingHorizontal: Spacing.xl, paddingBottom: Spacing.huge },
    showcaseGrid: { gap: 28, alignItems: 'center' },
    showcaseGridWide: { flexDirection: 'row', justifyContent: 'center', alignItems: 'flex-start', gap: 32 },
    showcaseCard: { width: '100%', maxWidth: 300, alignItems: 'center' },
    showcaseCardWide: { width: 280 },
    showcaseFrame: {
        width: '100%', aspectRatio: 840 / 2400,
        borderRadius: 20, borderWidth: 5, borderColor: Colors.textPrimary,
        overflow: 'hidden', backgroundColor: Colors.surface, ...Shadow.md, marginBottom: 14,
    },
    showcaseImage: { width: '100%', height: '100%' },
    showcaseTitle: { fontSize: 15.5, fontWeight: '700', color: Colors.textPrimary, marginBottom: 5, textAlign: 'center' },
    showcaseDesc: { fontSize: 12.5, color: Colors.textSecondary, lineHeight: 18, textAlign: 'center' },

    bridgeSection: { paddingHorizontal: Spacing.xl, paddingBottom: Spacing.huge },
    bridgeInner: { alignItems: 'center' },
    bridgeInnerWide: { paddingHorizontal: 40 },
    bridgeProblem: { fontSize: 17, fontWeight: '600', color: Colors.textPrimary, lineHeight: 25, textAlign: 'center', maxWidth: 640, marginBottom: 26 },
    bridgeFlow: { alignItems: 'center', gap: 8, marginTop: 8, marginBottom: 20 },
    bridgeFlowWide: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center' },
    bridgeStep: { backgroundColor: Colors.surface, borderRadius: Radius.pill, paddingHorizontal: 16, paddingVertical: 9, borderWidth: 1, borderColor: Colors.border },
    bridgeStepText: { fontSize: 12.5, fontWeight: '700', color: Colors.textPrimary },
    bridgeArrow: { fontSize: 14, color: Colors.textMuted, marginHorizontal: 2 },
    bridgeExplainer: { fontSize: 13.5, color: Colors.textSecondary, lineHeight: 20, textAlign: 'center', maxWidth: 560 },

    journeySection: { paddingHorizontal: Spacing.xl, paddingBottom: Spacing.huge },
    sectionEyebrow: { fontSize: 11.5, fontWeight: '700', color: Colors.primary, letterSpacing: 0.6, textAlign: 'center', marginBottom: 10 },
    sectionTitle: { fontSize: 24, fontWeight: '700', color: Colors.textPrimary, marginBottom: 8, textAlign: 'center' },
    sectionSubtitle: { fontSize: 13.5, color: Colors.textMuted, textAlign: 'center', marginBottom: 30, maxWidth: 480, alignSelf: 'center', lineHeight: 19 },
    journeyRow: { gap: 14 },
    journeyCard: { backgroundColor: Colors.surface, borderRadius: Radius.lg, padding: 20, borderWidth: 1, borderColor: Colors.border, ...Shadow.sm },
    stepIconBadge: {
        width: 40, height: 40, borderRadius: Radius.md, backgroundColor: Colors.primary + '18',
        alignItems: 'center', justifyContent: 'center', marginBottom: 12,
    },
    journeyTitle: { fontSize: 15.5, fontWeight: '800', color: Colors.textPrimary, marginBottom: 6 },
    journeyDesc: { fontSize: 12.5, color: Colors.textSecondary, lineHeight: 18 },

    // The Loop -- a literal circle, not a decorative flourish: Fund's own
    // description ("financing matched to what the business can now prove")
    // feeds back into Data, so an eight-item linear row would misstate the
    // one structural fact that matters here -- it doesn't end. Desktop only
    // (isWide) -- the same content renders as journeyRow's linear cards
    // below 900px, where a circle this size has no room to be legible.
    loopWrap: { width: '100%', alignItems: 'center' },
    loopRing: { width: LOOP_SIZE, height: LOOP_SIZE, alignItems: 'center', justifyContent: 'center' },
    loopCenter: {
        position: 'absolute', width: 148, height: 148, borderRadius: 74,
        backgroundColor: Colors.surface, borderWidth: 1.5, borderColor: Colors.border, borderStyle: 'dashed',
        alignItems: 'center', justifyContent: 'center', gap: 6,
    },
    loopCenterLogo: { width: 30, height: 30, borderRadius: 8 },
    loopCenterLabel: { fontSize: 13, fontWeight: '700', color: Colors.textPrimary },
    loopNode: {
        position: 'absolute', top: '50%', left: '50%', width: 128, marginLeft: -64, marginTop: -56,
        alignItems: 'center',
    },
    loopNodeDot: {
        width: 42, height: 42, borderRadius: 13, backgroundColor: Colors.surface, borderWidth: 1, borderColor: Colors.border,
        alignItems: 'center', justifyContent: 'center', marginBottom: 8, ...Shadow.sm,
    },
    loopNodeTitle: { fontSize: 12.5, fontWeight: '700', color: Colors.textPrimary, marginBottom: 3, textAlign: 'center' },
    loopNodeDesc: { fontSize: 9.5, color: Colors.textMuted, lineHeight: 13, textAlign: 'center' },

    featureSection: { paddingHorizontal: Spacing.xl, paddingBottom: Spacing.huge },
    featureGrid: { gap: 14 },
    featureGridWide: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center' },
    featureCard: { backgroundColor: Colors.surface, borderRadius: Radius.lg, padding: 20, borderWidth: 1, borderColor: Colors.border, ...Shadow.sm },
    featureCardWide: { width: 260 },
    featureTitle: { fontSize: 14.5, fontWeight: '800', color: Colors.textPrimary, marginBottom: 6 },
    featureDesc: { fontSize: 12.5, color: Colors.textSecondary, lineHeight: 18 },

    lenderSection: { backgroundColor: Colors.surface, borderTopWidth: 1, borderBottomWidth: 1, borderColor: Colors.border, paddingVertical: Spacing.huge, marginBottom: 32 },
    lenderInner: { paddingHorizontal: Spacing.xl, alignItems: 'flex-start' },
    lenderInnerWide: { paddingHorizontal: 64, alignItems: 'center' },
    lenderEyebrow: { fontSize: 11.5, fontWeight: '700', color: Colors.secondary, letterSpacing: 0.6, marginBottom: 14 },
    lenderHeadline: { fontSize: 25, fontWeight: '700', color: Colors.textPrimary, lineHeight: 32, marginBottom: 14, maxWidth: 640 },
    lenderHeadlineWide: { fontSize: 32, lineHeight: 40, textAlign: 'center' },
    lenderSubhead: { fontSize: 14, color: Colors.textSecondary, lineHeight: 21, marginBottom: 28, maxWidth: 640 },

    lenderStepRow: { gap: 14, width: '100%', marginBottom: 22 },
    lenderStepRowWide: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center' },
    lenderStepCard: { backgroundColor: Colors.bg, borderRadius: Radius.lg, padding: 18, borderWidth: 1, borderColor: Colors.border, ...Shadow.sm },
    lenderStepCardWide: { width: 220 },
    lenderStepIconBadge: {
        width: 40, height: 40, borderRadius: Radius.md, backgroundColor: Colors.secondary + '18',
        alignItems: 'center', justifyContent: 'center', marginBottom: 12,
    },

    lenderCallout: {
        width: '100%', backgroundColor: Colors.bg, borderRadius: Radius.lg, borderWidth: 1, borderColor: Colors.border,
        padding: 20, marginBottom: 26, gap: 10,
    },
    lenderCalloutWide: { maxWidth: 620 },
    lenderCalloutTitle: { fontSize: 15.5, fontWeight: '700', color: Colors.textPrimary, marginBottom: 4 },
    lenderCalloutRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 9 },
    lenderCalloutText: { flex: 1, fontSize: 12.5, color: Colors.textSecondary, lineHeight: 18 },

    lenderPreviewFrame: {
        width: '100%', maxWidth: 720, aspectRatio: 1280 / 470,
        borderRadius: Radius.lg, borderWidth: 1, borderColor: Colors.border,
        overflow: 'hidden', backgroundColor: Colors.bg, ...Shadow.lg, marginBottom: 8,
    },
    lenderPreviewImage: { width: '100%', height: '100%' },
    lenderPreviewCaption: { fontSize: 11.5, color: Colors.textMuted, marginBottom: 22, textAlign: 'center' },

    lenderCtaBtn: { backgroundColor: Colors.secondary, borderRadius: Radius.pill, paddingHorizontal: 28, paddingVertical: 15, ...Shadow.sm, marginBottom: 12 },
    lenderCtaText: { color: '#fff', fontWeight: '800', fontSize: 15 },
    lenderDemoLink: { color: Colors.secondary, fontWeight: '700', fontSize: 13, marginBottom: 14 },
    lenderDisclaimer: { fontSize: 11.5, color: Colors.textMuted, textAlign: 'center', maxWidth: 420 },

    pilotSection: { paddingVertical: Spacing.huge, marginBottom: 32 },
    pilotInner: { paddingHorizontal: Spacing.xl, alignItems: 'flex-start' },
    pilotInnerWide: { paddingHorizontal: 64, maxWidth: 820, alignSelf: 'center', alignItems: 'center' },
    pilotEyebrow: { fontSize: 11.5, fontWeight: '700', color: Colors.primary, letterSpacing: 0.6, marginBottom: 14 },
    pilotHeadline: { fontSize: 25, fontWeight: '700', color: Colors.textPrimary, lineHeight: 32, marginBottom: 14, maxWidth: 640 },
    pilotHeadlineWide: { fontSize: 30, lineHeight: 38, textAlign: 'center' },
    pilotSubhead: { fontSize: 14, color: Colors.textSecondary, lineHeight: 21, marginBottom: 22, maxWidth: 560 },
    pilotPointsCol: { gap: 10, marginBottom: 26, alignSelf: 'stretch' },
    pilotPointRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 9 },
    pilotPointText: { flex: 1, fontSize: 13, color: Colors.textSecondary, lineHeight: 19 },
    pilotCtaBtn: { backgroundColor: Colors.primary, borderRadius: Radius.pill, paddingHorizontal: 28, paddingVertical: 15, ...Shadow.sm },
    pilotCtaText: { color: '#fff', fontWeight: '800', fontSize: 15 },

    footer: {
        paddingHorizontal: Spacing.xl, paddingVertical: Spacing.xxl, alignItems: 'center',
        borderTopWidth: 1, borderTopColor: Colors.border, gap: 10,
    },
    footerText: { fontSize: 12, color: Colors.textMuted, textAlign: 'center', maxWidth: 640, lineHeight: 18 },
    footerLinks: { flexDirection: 'row', alignItems: 'center', gap: 20 },
    footerContactLink: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    footerContactLinkText: { fontSize: 13, color: Colors.primary, fontWeight: '700' },
});
