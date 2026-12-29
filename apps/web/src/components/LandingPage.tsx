import Link from "next/link";
import type { User } from "@supabase/supabase-js";
import { brandConfig } from "@/lib/brand";

const workflow = [
  { title: "Describe the idea", detail: "Choose your audience and the question to investigate.", color: "bg-butter" },
  { title: "Let the panel deliberate", detail: "Simulated personas react independently, surface objections, and challenge each other.", color: "bg-lilac" },
  { title: "Choose the next test", detail: "Review audience segments, uncertainty, and practical validation experiments.", color: "bg-mint" },
];

export function LandingPage({ user }: { user?: User | null }) {
  return (
    <main className="min-h-screen bg-paper text-ink">
      <header className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-4 sm:px-8 lg:px-10">
        <Link href="/" className="flex min-w-0 shrink-0 items-center gap-2 rounded-md" aria-label={brandConfig.name+" home"}>
          <span aria-hidden="true" className="flex size-9 shrink-0 items-center justify-center rounded-xl border border-line bg-surface text-lg">{brandConfig.mark}</span>
          <span className="min-w-0">
            <span className="block text-base font-semibold tracking-tight">{brandConfig.name}</span>
            <span className="hidden text-xs text-muted-ink md:block">{brandConfig.descriptor}</span>
          </span>
        </Link>
        <nav className="flex shrink-0 items-center gap-1 sm:gap-3" aria-label="Public navigation">
          <Link href="/sample-report" className="inline-flex min-h-10 items-center rounded-lg px-2 text-xs font-medium text-muted-ink hover:text-ink sm:text-sm">Sample report</Link>
          <Link href={user?"/app":"/login"} className="inline-flex min-h-10 items-center rounded-lg border border-line-strong bg-surface px-3.5 text-xs font-semibold hover:bg-paper sm:text-sm">{user?"Workspace":"Sign in"}</Link>
        </nav>
      </header>

      <section className="mx-auto grid max-w-6xl items-center gap-7 px-4 pb-9 pt-7 sm:px-8 sm:pb-12 sm:pt-10 lg:grid-cols-[1.07fr_0.93fr] lg:gap-12 lg:px-10 lg:py-14" aria-labelledby="landing-title">
        <div className="min-w-0">
          <p className="mb-3 text-sm font-medium text-muted-ink">AI-assisted market validation</p>
          <h1 id="landing-title" className="max-w-xl text-[2.5rem] font-semibold leading-[1.06] tracking-[-0.05em] sm:text-5xl lg:text-[3.65rem]">
            Pressure-test your idea before you build.
          </h1>
          <p className="mt-4 max-w-xl text-base leading-7 text-muted-ink sm:text-lg">Explore how a simulated customer panel reacts to your idea. Understand objections, price sensitivity, and what to test with real people.</p>
          <div className="mt-5 flex flex-wrap gap-2.5">
            <Link className="inline-flex min-h-11 flex-1 items-center justify-center whitespace-nowrap rounded-lg bg-coral px-4 py-2.5 text-sm font-semibold text-ink hover:bg-coral/85 sm:flex-none sm:px-5" href={user?"/app/new":"/login"}>Start a simulation</Link>
            <Link className="inline-flex min-h-11 flex-1 items-center justify-center whitespace-nowrap rounded-lg border border-line-strong bg-surface px-4 py-2.5 text-sm font-semibold hover:bg-paper sm:flex-none sm:px-5" href="/sample-report">View sample report</Link>
          </div>
          <p className="mt-3 text-xs leading-5 text-muted-ink">Directional insights, not measured customer demand.</p>
        </div>

        <article className="min-w-0 border border-line-strong bg-surface p-4 shadow-[5px_5px_0_var(--line)] sm:p-5" aria-label="Illustrative idea review">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-3 text-sm">
            <span className="font-semibold">Idea review</span>
            <span className="rounded-full bg-lilac px-2.5 py-1 text-xs font-medium">Illustrative sample</span>
          </div>
          <div className="py-3">
            <p className="text-xs font-medium text-muted-ink">The idea</p>
            <p className="mt-1 font-medium leading-6">A repair service that picks up household items from busy renters.</p>
          </div>
          <div className="grid gap-2.5 border-t border-line py-3 sm:grid-cols-2">
            <div className="border-l-2 border-coral bg-paper p-3">
              <p className="text-xs font-medium text-muted-ink">Audience signal</p>
              <p className="mt-1 text-sm leading-5">Convenience matters when pickup is dependable.</p>
            </div>
            <div className="border-l-2 border-mint bg-paper p-3">
              <p className="text-xs font-medium text-muted-ink">Decision condition</p>
              <p className="mt-1 text-sm leading-5">Test pickup windows before expanding.</p>
            </div>
          </div>
          <Link href="/sample-report" className="inline-flex min-h-10 items-center gap-1 text-sm font-semibold underline decoration-line-strong underline-offset-4 hover:decoration-ink">Read the example report <span aria-hidden="true">&rarr;</span></Link>
        </article>
      </section>

      <section id="how-it-works" className="border-y border-line bg-surface" aria-labelledby="workflow-title">
        <div className="mx-auto max-w-6xl px-4 py-7 sm:px-8 sm:py-9 lg:px-10">
          <h2 id="workflow-title" className="text-2xl font-semibold tracking-[-0.03em] sm:text-3xl">How it works</h2>
          <ol className="mt-4 grid divide-y divide-line border border-line md:grid-cols-3 md:divide-x md:divide-y-0">
            {workflow.map((step,index)=><li key={step.title} className="flex items-start gap-3 bg-surface p-4">
              <span aria-hidden="true" className={`inline-flex size-8 shrink-0 items-center justify-center rounded-full text-sm font-semibold ${step.color}`}>{index+1}</span>
              <div className="min-w-0"><h3 className="text-base font-semibold tracking-tight">{step.title}</h3><p className="mt-1 text-sm leading-6 text-muted-ink">{step.detail}</p></div>
            </li>)}
          </ol>
          <p className="mt-4 max-w-3xl text-sm leading-6 text-muted-ink"><strong className="text-ink">A useful caveat:</strong> synthetic research helps frame hypotheses and find questions worth asking, but cannot replace interviews, observation, or real buying behavior.</p>
        </div>
      </section>
      <footer className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-5 text-xs text-muted-ink sm:px-8 lg:px-10">
        <span>Skeptiq / Explore before you invest.</span>
        <Link href={user?"/app/new":"/login"} className="inline-flex min-h-10 items-center rounded-lg px-2 text-sm font-semibold text-ink underline underline-offset-4">{user?"New simulation":"Get started"}</Link>
      </footer>
    </main>
  );
}
