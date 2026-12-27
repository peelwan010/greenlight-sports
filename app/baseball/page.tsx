import Link from "next/link";

export const dynamic = "force-static";

export default function BaseballRetired() {
  return (
    <main className="mx-auto flex min-h-[70vh] max-w-2xl flex-col items-center justify-center px-5 text-center">
      <div className="label text-[var(--accent)]">Baseball · MLB</div>
      <h1 className="mt-3 font-display text-[28px] font-semibold leading-tight tracking-[-0.03em] text-[var(--heading)]">
        Baseball coverage has been retired.
      </h1>
      <p className="mt-3 max-w-xl text-[13.5px] leading-relaxed text-[var(--muted)]">
        GreenLight now covers football, basketball and tennis. Past baseball history stays saved in the archive.
      </p>
      <Link href="/" className="btn mt-5">
        Open today&apos;s board
      </Link>
    </main>
  );
}
