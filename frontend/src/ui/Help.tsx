import { useEffect, useState } from "react";
import { getReference } from "../api";
import type { Reference } from "../types";
import { Modal } from "./Glass";

/** How to use the globe, and where the data come from. */
export function Help({ onClose }: { onClose: () => void }) {
  const [ref, setRef] = useState<Reference | null>(null);
  useEffect(() => { getReference().then(setRef).catch(() => undefined); }, []);
  return (
    <Modal label="Help" onClose={onClose}>
      <div className="modal-body sheet-body">
        <h2>Help</h2>
        <h3>Moving around</h3>
        <dl className="glossary">
          <div><dt>Turn the Earth</dt><dd>Drag with the left mouse button</dd></div>
          <div><dt>Move the view sideways</dt><dd>Drag with the right mouse button</dd></div>
          <div><dt>Tilt and rotate</dt><dd>Drag with the middle mouse button, or hold Ctrl and drag</dd></div>
          <div><dt>Zoom</dt><dd>Mouse wheel, pinch, the + and − keys, or the buttons on the right</dd></div>
          <div><dt>Follow an object</dt><dd>Select it, then press the target button on the right. Drag to turn around it, and press the button again to let go</dd></div>
          <div><dt>Start over</dt><dd>The compass button puts north up and shows the whole Earth</dd></div>
          <div><dt>Choose what is drawn</dt><dd>The layers button on the right. Possible landing areas are the first one in Rocket Lab</dd></div>
          <div><dt>Find anything</dt><dd>The search box finds places, satellites, launch sites, rockets, documented flights and commands</dd></div>
          <div><dt>See the tutorial again</dt><dd>Settings, Show the tutorial</dd></div>
          <div><dt>Get help building a rocket</dt><dd>Guide me, at the bottom of the builder</dd></div>
        </dl>
        <h3>The work areas</h3>
        <p>Rocket Lab takes you through building a rocket in nine steps, flies it and works out where its parts could land. Weather Planning works for any place without a rocket. Satellite Explorer works without either. They share one place and one clock, and you decide when to copy a place or time to a rocket.</p>
        <h3>Your data</h3>
        <p>Rockets, settings and imported files stay in this browser on this computer. They are not uploaded to an account. Clearing the browser’s data deletes them, so export anything you want to keep or move.</p>
        <h3>What the results mean</h3>
        <p>A simulation estimates where parts could land. It does not locate a real object, and it is not a safety clearance. Ask the range, the aviation authority and the landowner before any real launch.</p>
        <h3>Data sources</h3>
        {ref ? ref.sources.map((x) => <article key={x.id} className="src"><h3>{x.url ? <a href={x.url} target="_blank" rel="noreferrer">{x.title}</a> : x.title}</h3><p>{x.publisher}. {x.use}</p></article>) : <p className="hint">Loading the list of sources…</p>}
      </div>
    </Modal>
  );
}
