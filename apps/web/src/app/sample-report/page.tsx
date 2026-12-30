import Link from "next/link";
import { brandConfig } from "@/lib/brand";

export const metadata={title:"Sample report | Skeptiq",description:"Explore a fictional market-validation report without an account."};
const stages=[
 ["Market reconnaissance","Frame the target market and unknowns."],
 ["Persona generation","Create fictional panel roles."],
 ["Independent reactions","Collect initial objections and price assumptions."],
 ["Clustering","Group similar reaction patterns."],
 ["Cross-talk","Challenge competing positions."],
 ["Synthesis","Turn evidence from the simulation into testable hypotheses."]
];
const evidence=[
 {role:"Time-pressed renter",signal:"Convenience",quote:"I would pay for a repair if I didn't have to spend my Saturday waiting for a pickup.",condition:"Reliable two-hour pickup windows",color:"bg-butter"},
 {role:"Budget-conscious renter",signal:"Price transparency",quote:"If I don't know the final repair price before collection, I'd rather replace the item.",condition:"Written quote before commitment",color:"bg-lilac"},
 {role:"Cautious household",signal:"Trust",quote:"I'm not handing over an expensive appliance without a receipt and a clear return policy.",condition:"Proof of collection and return tracking",color:"bg-mint"}
];
export default function SampleReport() {
 return <main className="min-h-screen bg-paper text-ink">
  <header className="mx-auto flex max-w-5xl items-center justify-between px-5 py-6 sm:px-8">
   <Link href="/" className="rounded-lg text-sm font-semibold hover:underline">{brandConfig.name} / Home</Link>
   <Link href="/app/new" className="rounded-lg bg-coral px-4 py-2.5 text-sm font-semibold hover:bg-coral/85">Start your own</Link>
  </header>
  <div className="mx-auto max-w-5xl space-y-8 px-5 pb-16 sm:px-8">
   <section className="border-y border-line py-8 sm:py-12">
    <p className="mb-4 text-sm font-semibold text-muted-ink">Illustrative sample / no account or AI inference required</p>
    <h1 className="max-w-3xl text-4xl font-semibold tracking-[-0.05em] sm:text-6xl">Can pickup make repair more convenient?</h1>
    <p className="mt-4 max-w-2xl text-lg leading-8 text-muted-ink">A repair service that collects household items from busy renters, quotes the repair, and returns the finished item.</p>
    <p className="mt-6 max-w-3xl rounded-xl border border-line bg-surface p-4 text-sm leading-6"><strong>Reading guide:</strong> this is a hand-authored fictional report, not a live simulation or customer research. The statements below illustrate what Skeptiq would help you investigate; they are not observed market evidence.</p>
   </section>
   <section className="grid gap-4 sm:grid-cols-[1.3fr_1fr]" aria-label="Decision and hypothesis">
    <div className="border border-line-strong bg-surface p-6 shadow-[5px_5px_0_var(--line)]">
     <p className="text-xs font-semibold uppercase tracking-wider text-muted-ink">Directional decision</p>
     <h2 className="mt-3 text-2xl font-semibold tracking-tight">Test demand before expanding the service area.</h2>
     <p className="mt-3 leading-7 text-muted-ink">Convenience is a possible selling point. The interesting question is whether renters will trade money for predictable pickup and an agreed repair price.</p>
    </div>
    <div className="border border-line bg-butter/60 p-6">
     <h2 className="font-semibold">Biggest uncertainty</h2>
     <p className="mt-3 leading-7">Will the repair be worth the total cost once delivery and turnaround are included? A landing page alone cannot answer that.</p>
    </div>
   </section>
   <section>
    <h2 className="text-2xl font-semibold tracking-tight">What the panel investigates</h2>
    <p className="mt-2 text-sm text-muted-ink">Three example fictional perspectives, with a condition to test for each.</p>
    <div className="mt-5 grid gap-4 md:grid-cols-3">{evidence.map(item=><article key={item.role} className="flex flex-col border border-line bg-surface p-5">
     <span className={item.color+" self-start rounded-md px-2.5 py-1 text-xs font-semibold"}>{item.signal}</span>
     <h3 className="mt-4 text-lg font-semibold">{item.role}</h3>
     <blockquote className="mt-3 flex-1 border-l-2 border-coral pl-3 text-sm leading-7 text-ink">&ldquo;{item.quote}&rdquo;</blockquote>
     <p className="mt-5 border-t border-line pt-4 text-xs font-semibold text-muted-ink">Test condition</p>
     <p className="mt-1 text-sm font-medium">{item.condition}</p>
    </article>)}</div>
   </section>
   <section className="border border-line bg-surface p-6 sm:p-8">
    <h2 className="text-2xl font-semibold tracking-tight">A practical next experiment</h2>
    <ol className="mt-5 grid gap-4 sm:grid-cols-3">
     {["Interview 10 local renters about the last item they considered repairing.","Offer a narrow pickup pilot with an upfront quote and clear return window.","Measure paid bookings, cancellations and the reasons for declining."].map((item,i)=><li key={item} className="border-t border-line pt-4 text-sm leading-6"><span className="mb-2 block font-semibold text-muted-ink">0{i+1}</span>{item}</li>)}
    </ol>
    <p className="mt-6 text-sm text-muted-ink">Success criteria are for you to decide, based on real costs and demand. There are no measured adoption percentages in this sample.</p>
   </section>
   <section>
    <h2 className="text-2xl font-semibold tracking-tight">How a real run works</h2>
    <ol className="mt-4 grid gap-3 sm:grid-cols-2 md:grid-cols-3">{stages.map(([title,detail],i)=><li key={title} className="border border-line bg-surface p-4">
      <span className="font-mono text-xs text-muted-ink">0{i+1}</span>
      <h3 className="mt-2 font-semibold">{title}</h3><p className="mt-1 text-sm leading-6 text-muted-ink">{detail}</p>
    </li>)}</ol>
    <p className="mt-4 text-sm leading-6 text-muted-ink">The worker writes stage outputs to PostgreSQL. The dashboard follows the run and the resulting report links back to statements from its simulated panel. Synthetic evidence helps choose your next real-world test; it does not establish actual demand.</p>
   </section>
   <footer className="flex flex-wrap items-center justify-between gap-4 border-t border-line pt-6">
    <Link href="/" className="text-sm font-semibold hover:underline">Back to home</Link><Link href="/app/new" className="rounded-lg bg-coral px-5 py-3 text-sm font-semibold hover:bg-coral/85">Try with your idea</Link>
   </footer>
  </div>
 </main>;
}
