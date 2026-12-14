type Props = {
  onFleet: () => void;
  onBattle: () => void;
};

export function HomeScreen({ onFleet, onBattle }: Props) {
  return (
    <main className="home">
      <h1 className="home-title">Proelium</h1>
      <nav className="home-actions" aria-label="Main">
        <button type="button" className="pill" onClick={onFleet}>My Fleet</button>
        <button type="button" className="pill" onClick={onBattle}>Battle</button>
      </nav>
    </main>
  );
}
