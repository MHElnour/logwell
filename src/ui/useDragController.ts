import type { MutableRef } from "preact/hooks";
import { useEffect, useRef } from "preact/hooks";
import { type DragController, type DragPoint, beginPointerDrag, createAutoScroller, scrollersAround } from "./drag";

/** The controller of the drag in progress, or null. Unmounting mid-drag cancels it, which removes the ghost and every listener. */
export function useDragController(): MutableRef<DragController | null> {
	const controller = useRef<DragController | null>(null);
	useEffect(() => () => controller.current?.cancel(), []);
	return controller;
}

/** The `selector` element a press landed on, or null when it landed on an input, button or link inside it (those keep their click). */
export function pressedItem(e: PointerEvent, selector: string): HTMLElement | null {
	const target = e.target as HTMLElement | null;
	const item = target?.closest<HTMLElement>(selector) ?? null;
	return item === null || target?.closest("input, button, a") != null ? null : item;
}

/** A drag of a card over the page (`beginGhostDrag`). `Hit` is where a point lands. */
interface GhostDrag<Hit> {
	/** What is copied, what the copy is put in, and its class. */
	source: HTMLElement;
	root: HTMLElement;
	cls: string;
	/** Takes off what is inside the copy the ids and marks that belong to the card itself. */
	strip: (ghost: HTMLElement) => void;
	/** What scrolls inside `root` while the card is held near its edge; what scrolls `root` itself is found here. */
	scrollers: () => Iterable<HTMLElement>;
	land: (p: DragPoint) => Hit;
	onStart: () => void;
	/** The pointer moved, or something scrolled under it. */
	onOver: (hit: Hit) => void;
	/** The drag is over: dropped (then `onDrop` follows) or cancelled. */
	onEnd: () => void;
	onDrop: (hit: Hit) => void;
}

/**
 * A copy of `source` drawn over it in `root`, without the marks of the card itself. Its class is `position: fixed` at 0, 0: it
 * stays with the pointer while `root` scrolls, and never makes a scroller longer. What such an element is placed in
 * depends on the elements around it, so its place is measured.
 */
function placeGhost({ source, root, cls, strip }: Pick<GhostDrag<unknown>, "source" | "root" | "cls" | "strip">): HTMLElement {
	const rect = source.getBoundingClientRect();
	const ghost = source.cloneNode(true) as HTMLElement;
	ghost.classList.remove("is-dragging", "is-selected");
	ghost.classList.add(cls);
	for (const attr of ["data-task-id", "role", "aria-selected", "tabindex", "id"]) ghost.removeAttribute(attr);
	strip(ghost);
	ghost.setAttribute("aria-hidden", "true");
	ghost.style.width = `${rect.width}px`;
	root.appendChild(ghost);
	const origin = ghost.getBoundingClientRect();
	ghost.style.left = `${rect.left - origin.left}px`;
	ghost.style.top = `${rect.top - origin.top}px`;
	return ghost;
}

/**
 * Drags the card `item` with a copy of it under the pointer. The card keeps its place (dimmed), because what it is in
 * scrolls and would clip a card moved by a transform. A second press (the right button, another pointer) never cancels a
 * drag in progress.
 */
export function beginGhostDrag<Hit>(e: PointerEvent, item: HTMLElement, controller: MutableRef<DragController | null>, drag: GhostDrag<Hit>): void {
	if (controller.current?.active) return;
	let ghost: HTMLElement | null = null;
	let mine: DragController | null = null;
	let around: HTMLElement[] = [];
	let last: DragPoint | null = null;
	const scroller = createAutoScroller(() => [...drag.scrollers(), ...around]);
	const doc = item.ownerDocument;
	// A scroll moves what is under a still pointer: the place it lands on follows. Scroll does not bubble, and what
	// scrolls may be around `root`: listen in the capture phase, on the document.
	const onScroll = (ev: Event) => {
		const el = ev.target as Node;
		if (last !== null && (el.contains(drag.root) || drag.root.contains(el))) drag.onOver(drag.land(last));
	};
	const clear = () => {
		scroller.stop();
		doc.removeEventListener("scroll", onScroll, true);
		ghost?.remove();
		ghost = null;
		if (controller.current === mine) controller.current = null;
		drag.onEnd();
	};
	mine = beginPointerDrag(e, item, {
		onStart() {
			ghost = placeGhost(drag);
			around = scrollersAround(drag.root);
			doc.addEventListener("scroll", onScroll, true);
			drag.onStart();
		},
		onMove(p, origin) {
			if (ghost !== null) ghost.style.transform = `translate(${p.x - origin.x}px, ${p.y - origin.y}px)`;
			last = p;
			scroller.update(p);
			drag.onOver(drag.land(p));
		},
		onDrop(p) {
			const hit = drag.land(p);
			clear();
			drag.onDrop(hit);
		},
		onCancel: clear,
	});
	if (mine !== null) controller.current = mine;
}
