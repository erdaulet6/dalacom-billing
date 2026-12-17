/**
 * The village map in the app (the user, 14.12: one vector map in the manner of 2ГИС, dmap.tsx). This component keeps the API
 * the screens already use (the map tab, the address step, the installer, the console), so every map changes at once.
 * The former 3D scene /map/manshuk/ stays on the server for the site; the app does not start it any more.
 * Coordinates given to and from this component are ВПТС metres (vmap.tsx p: x east, y south).
 */
import { forwardRef, useImperativeHandle, useRef } from "react";
import { DMap, type DMapApi, type MapRole } from "./dmap.tsx";

export type Map3DApi = { fly: (x: number, y: number, dist?: number) => void };
type Props = {
  selected?: string | null;                                 // the chosen house: purple roof, the pin, the camera centres on it
  onHouse?: (id: string) => void;                           // a tap on a house
  onMove?: (c: { x: number; y: number; moving: boolean }) => void;   // the point picker: the ground under the middle of the map
  pick?: boolean;                                           // the point picker: one finger moves the map, houses are not chosen
  start?: { x: number; y: number; dist?: number } | null;   // where the camera first looks (metres)
  network?: boolean;                                        // the engineering layers (cables, cabinets, poles)
  role?: MapRole;                                           // whose map: subscriber (default) / installer / staff
  point?: { x: number; y: number } | null;                  // the gate the subscriber marked (metres): a red pin
  still?: boolean;                                          // a picture, not a map to move (thumbnails, previews)
  jobs?: string[];                                          // the installer's jobs: their houses get a marker
  pad?: { top?: number; bottom?: number };                  // pixels under the page's header and bottom sheet (the fit avoids them)
  label: string;
};
/** the former camera distance → the width of the view in metres */
const spanOf = (dist?: number) => Math.round((dist ?? 150) * 1.5);

export const Map3D = forwardRef<Map3DApi, Props>(function Map3D({ selected, onHouse, onMove, pick, start, network, role, point, still, jobs, label, pad }, ref) {
  const m = useRef<DMapApi>(null);
  useImperativeHandle(ref, () => ({ fly: (x, y, dist) => m.current?.fly(x, y, dist ? spanOf(dist) : undefined) }), []);
  return <DMap ref={m} role={role ?? (network ? "staff" : "subscriber")} selected={selected} label={label} point={point} still={still} jobs={jobs} pad={pad}
    start={start ? { x: start.x, y: start.y, span: spanOf(start.dist) } : null}
    onHouse={pick ? undefined : (h) => onHouse?.(h.id)} onMove={onMove} />;
});
