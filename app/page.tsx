import { ShogiBoard } from "@/components/ShogiBoard";

export default function Home() {
  return (
    <main className="flex min-h-screen w-full flex-col items-center justify-center gap-6 px-3 py-8 sm:px-8 sm:py-12">
      <header className="text-center">
        <p className="mb-1 text-xs font-semibold tracking-[0.3em] text-amber-800 sm:text-sm">
         
        </p>
        <h1 className="text-2xl font-bold tracking-wider text-stone-900 sm:text-4xl">
          マナ将棋
        </h1>
      </header>
      <ShogiBoard />
    </main>
  );
}
