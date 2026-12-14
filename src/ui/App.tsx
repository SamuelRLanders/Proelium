import { useState } from "react";
import { HomeScreen } from "./HomeScreen";
import { SideMenu } from "./SideMenu";

export function App() {
  const [menuOpen, setMenuOpen] = useState(false);

  return (
    <>
      <HomeScreen />
      <SideMenu open={menuOpen} onToggle={() => setMenuOpen((o) => !o)} onClose={() => setMenuOpen(false)} />
    </>
  );
}
