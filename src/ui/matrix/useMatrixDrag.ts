import { useRef, useState } from "preact/hooks";
import type { Quadrant } from "../../domain/queries";
import type { ID } from "../../domain/types";
import { type DragPoint, hitTest, overDetailsPane } from "../drag";
import { beginGhostDrag, pressedItem, useDragController } from "../useDragController";

// Dragging a matrix card onto a quadrant. The gesture and the copy under the pointer are shared
// (`beginGhostDrag`); this file only says where it landed. The drop itself is the
// caller's: one TaskService.update, so one undo entry.

interface MatrixDragDeps {
	/** The grid element: it holds the quadrant sections and the ghost. */
	grid: () => HTMLElement | null;
	/** The quadrant a task is in now, or null when it is gone. */
	quadrantOfTask: (id: ID) => Quadrant | null;
	onDrop: (id: ID, to: Quadrant) => void;
}

interface MatrixDrag {
	/** The pointerdown handler for the grid (event delegation: one per grid). */
	onPointerDown: (e: PointerEvent) => void;
	/** The card being dragged and the quadrant under the pointer. State, so a re-render keeps the classes. */
	draggingId: ID | null;
	overQuadrant: Quadrant | null;
}

export function useMatrixDrag(deps: MatrixDragDeps): MatrixDrag {
	const depsRef = useRef(deps);
	depsRef.current = deps;
	const controller = useDragController();
	const [draggingId, setDraggingId] = useState<ID | null>(null);
	const [overQuadrant, setOverQuadrant] = useState<Quadrant | null>(null);

	const onPointerDown = (e: PointerEvent) => {
		const row = pressedItem(e, ".cp-task-row");
		if (row === null) return;
		const id = row.dataset.taskId;
		const grid = depsRef.current.grid();
		// A Completed history row shares its series task's id and never drags.
		if (id === undefined || row.dataset.occurrence !== undefined || grid === null) return;

		const sections = () => [...grid.querySelectorAll<HTMLElement>(".cp-matrix-q")];
		const quadrantAt = (p: DragPoint): Quadrant | null => {
			if (overDetailsPane(grid, p)) return null;
			const section = hitTest(p, sections());
			return (section?.dataset.quadrant as Quadrant | undefined) ?? null;
		};

		beginGhostDrag(e, row, controller, {
			source: row,
			root: grid,
			cls: "cp-matrix-ghost",
			strip: (ghost) => {
				for (const el of ghost.querySelectorAll("[id]")) el.removeAttribute("id");
			},
			// A long quadrant scrolls its body while the card is held near its top or bottom edge.
			// The quadrants themselves stay put, so the drop target needs no recomputing on scroll.
			scrollers: () => grid.querySelectorAll<HTMLElement>(".cp-matrix-q-body"),
			land: quadrantAt,
			onStart: () => setDraggingId(id),
			onOver: (to) => setOverQuadrant(to),
			onEnd: () => {
				setDraggingId(null);
				setOverQuadrant(null);
			},
			onDrop: (to) => {
				if (to !== null && to !== depsRef.current.quadrantOfTask(id)) depsRef.current.onDrop(id, to);
			},
		});
	};

	return { onPointerDown, draggingId, overQuadrant };
}
