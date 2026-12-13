import { useShell } from "../shell";
import { Modal, Toggle } from "./Glass";

/** Preferences that are changed rarely. Every one of them works at once and is kept in this browser. */
export function Settings({ onClose }: { onClose: () => void }) {
  const s = useShell(), v = s.settings, set = s.setSettings;
  return (
    <Modal label="Settings" className="small" onClose={onClose}>
      <div className="modal-body">
        <h2>Settings</h2>
        <section>
          <h3>Camera</h3>
          <Toggle label="Follow the rocket when playback starts" on={v.follow} onChange={(x) => set({ follow: x })} />
          <Toggle label="Keep following while I turn the view" on={v.orbit} onChange={(x) => set({ orbit: x })} note="Stay locked on the rocket while you drag around it." />
          <Toggle label="Flat map" on={s.flat} onChange={s.setFlat} />
        </section>
        <section>
          <h3>Look</h3>
          <Toggle label="Soft shadow on the Earth" on={v.shade} onChange={(x) => set({ shade: x })} note="For looks only, not day and night." />
          <Toggle label="Zoom buttons" on={v.zoom} onChange={(x) => set({ zoom: x })} />
        </section>
        <section>
          <h3>Your data</h3>
          <p>Everything stays in this browser. Export anything you want to keep.</p>
          <div className="row"><button type="button" className="quiet" onClick={() => { onClose(); s.teach(); }}>Show the tutorial</button><button type="button" className="quiet" onClick={() => { onClose(); s.help(); }}>Help and data sources</button></div>
        </section>
      </div>
    </Modal>
  );
}
