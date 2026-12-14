type Props = {
  onFleet: () => void;
};

export function HomeScreen({ onFleet }: Props) {
  return (
    <main className="home">
      <h1 className="home-title">Proelium</h1>
      <nav className="home-actions" aria-label="Main">
        <button type="button" className="pill" onClick={onFleet}>My Fleet</button>
        {/* Placeholder: wire up once the battle screen exists. */}
        <button type="button" className="pill">Battle</button>
      </nav>
    </main>
  );
}
