import "@fontsource/instrument-serif/400.css";
import "@fontsource/space-mono/400.css";
import { lazy, Suspense, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { Mark } from "./ui/Logo";
import "./styles/base.css";
import "./styles/shell.css";
import "./styles/areas.css";

// Phones are not supported, so they never load the globe.
const PHONE = matchMedia("(max-width: 640px), (pointer: coarse) and (max-height: 500px)");
// Names on the globe are drawn as pictures, so their typeface has to be there first.
const App = lazy(async () => {
  await Promise.allSettled([document.fonts.load("17px 'Instrument Serif'"), document.fonts.load("17px 'Space Mono'")]);
  return import("./App");
});

function Root() {
  const [phone, setPhone] = useState(PHONE.matches), [opened, setOpened] = useState(!PHONE.matches);
  useEffect(() => { const f = () => { setPhone(PHONE.matches); if (!PHONE.matches) setOpened(true); }; PHONE.addEventListener("change", f); return () => PHONE.removeEventListener("change", f); }, []);
  return (
    <>
      {/* A window that becomes narrow keeps its work and only covers it. */}
      {opened && <div className="root" inert={phone}><Suspense fallback={<div className="cover"><Mark /></div>}><App /></Suspense></div>}
      {phone && <main className="cover"><p className="brand"><Mark /><span>Legion</span></p><h1>Please view on desktop</h1><p>Legion needs a larger screen. Open it on a computer, or make this window wider.</p></main>}
    </>
  );
}
createRoot(document.getElementById("root")!).render(<Root />);
