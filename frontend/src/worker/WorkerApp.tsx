export function WorkerApp({ workspaceId }: { workspaceId: string }) {
  void workspaceId;
  return (
    <section className="panel mx-auto max-w-2xl p-8 text-center">
      <div className="section-kicker">ПОРТАЛ ПАКЕРА</div>
      <h1 className="mt-3 text-2xl font-semibold">Режим пакувальника складається в розробці</h1>
      <p className="mt-4 text-sm leading-6 text-muted">
        На жаль, режим пакувальника складу зараз знаходиться в розробці та буде
        доданий у наступних оновленнях. Слідкуйте за новинами релізів!
      </p>
    </section>
  );
}
