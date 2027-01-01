import type { Pose } from "./pose";
import { Line } from "./shapes";

// Stub: an upright branch log with a cut top, and one leaf on a side twig.

const TWIG = "#5B351D";
const LIMB = "#BC8454";
const CUT = "#F2DCBA";
const INK = "#2A170B";
const LEAF = "#5AB848";
const RING = "#A26B42";

/** A twig limb with its darker rim. */
const Limb = ({ d, w = 4.6 }: { d: string; w?: number }) => (
	<>
		<path d={d} fill="none" stroke={TWIG} stroke-width={w + 2.6} stroke-opacity="0.78" stroke-linecap="round" stroke-linejoin="round" />
		<Line d={d} w={w} color={LIMB} />
	</>
);

const Arm = ({ side, d, w }: { side: "l" | "r"; d: string; w?: number }) => (
	<g class={`c-arm-${side}`}>
		<Limb d={d} w={w} />
	</g>
);

const Leg = ({ side, d }: { side: "l" | "r"; d: string }) => (
	<g class={`c-leg-${side}`}>
		<Limb d={d} />
	</g>
);

const Twig = ({ at: [bx, by, tx, ty, rot], bare }: { at: number[]; bare?: boolean }) => (
	<>
		<g>
			<Limb d={`M ${bx} ${by} L ${tx} ${ty}`} w={4.8} />
			<ellipse cx={tx! + 0.6} cy={ty! - 0.2} rx="1.8" ry="2.4" fill={CUT} />
		</g>
		{bare !== true && (
			<g transform={`translate(${tx! - 1} ${ty}) rotate(${rot})`}>
				<g class="c-leaf">
					<Line d="M 0 0 Q 2.2 -4.5, 4.8 -7.2" w={3} color={TWIG} />
					<path d="M 2.6 -5.5 C 2.2 -13.8, 10.2 -16.5, 14.8 -10.8 C 12.2 -3.8, 6.2 -2, 2.6 -5.5 Z" fill={LEAF} />
					<Line d="M 5.4 -6.6 Q 8.8 -9.2, 11.8 -9.6" color={CUT} opacity={0.6} />
				</g>
			</g>
		)}
	</>
);

const Cylinder = ({ x, y, w, h, grad }: { x: number; y: number; w: number; h: number; grad: string }) => {
	const cx = x + w / 2;
	const bottom = y + h;
	return (
		<g class="c-body">
			<path
				d={`M ${x} ${y} L ${x} ${bottom - 5} Q ${x} ${bottom}, ${cx} ${bottom} Q ${x + w} ${bottom}, ${x + w} ${bottom - 5} L ${x + w} ${y} Z`}
				fill={grad}
				stroke={TWIG}
				stroke-width="2.5"
				stroke-opacity="0.65"
				stroke-linejoin="round"
			/>
			<Line d={`M ${x + 4} ${y + 9} L ${x + 4} ${y + 16}`} opacity={0.55} color={TWIG} />
			<Line d={`M ${x + w - 4} ${y + 8} L ${x + w - 4} ${y + 14.5}`} opacity={0.55} color={TWIG} />
			<Line d={`M ${x + w - 5.5} ${bottom - 12} L ${x + w - 5.5} ${bottom - 6}`} opacity={0.5} color={TWIG} />
			<ellipse cx={cx} cy={y} rx={w / 2} ry="5.5" fill={CUT} stroke={TWIG} stroke-width="2.5" stroke-opacity="0.6" />
			<ellipse cx={cx} cy={y} rx={w * 0.28} ry="2.6" fill="none" stroke={RING} stroke-width="2.5" opacity="0.58" />
		</g>
	);
};

const Eyes = ({ y, lookX = 0, lookY = 0, rx = 4.2, ry = 4.6, pupil = 2.6 }: { y: number; lookX?: number; lookY?: number; rx?: number; ry?: number; pupil?: number }) => (
	<g class="c-eyes">
		{[24.5, 37.5].map((x) => (
			<>
				<ellipse cx={x} cy={y} rx={rx} ry={ry} fill={CUT} />
				<ellipse cx={x + 0.3 + lookX} cy={y + 0.3 + lookY} rx={pupil} ry={pupil + (pupil > 2.5 ? 0.4 : 0.3)} fill={INK} />
			</>
		))}
	</g>
);

const Smile = () => (
	<g class="c-mouth">
		<Line d="M 28.5 50.2 Q 31 52.8, 33.5 50.2" w={2.6} color={INK} />
	</g>
);

const Dangling = () => (
	<>
		<Leg side="l" d="M 24.5 60 C 23.8 64.5, 23.5 68, 24 71.2 L 21 71.5" />
		<Leg side="r" d="M 37.5 60 C 38.2 64.5, 38.5 68, 38 71.2 L 41 71.5" />
	</>
);

export function stub(pose: Pose, grad: string) {
	const seated = { x: 18, y: 22, w: 26, h: 41.5, grad };
	const raised = { x: 18, y: 17, w: 26, h: 40, grad };
	switch (pose) {
		case "peek":
			return (
				<>
					<Twig at={[42.5, 42, 49.5, 38.5, -6]} />
					<g class="c-body">
						<path d="M 18 33 L 18 64 L 44 64 L 44 33 Z" fill={grad} stroke={TWIG} stroke-width="2.5" stroke-opacity="0.65" stroke-linejoin="round" />
						<Line d="M 22 41 L 22 48" opacity={0.55} color={TWIG} />
						<Line d="M 40 40 L 40 46" opacity={0.55} color={TWIG} />
						<ellipse cx="31" cy="33" rx="13" ry="5.2" fill={CUT} stroke={TWIG} stroke-width="2.5" stroke-opacity="0.6" />
						<ellipse cx="31" cy="33" rx="7.2" ry="2.5" fill="none" stroke={RING} stroke-width="2.5" opacity="0.58" />
					</g>
					<g class="c-head">
						<Eyes y={51.5} lookX={0.7} lookY={-0.8} />
					</g>
					<Arm side="l" d="M 19 57 C 13 56.5, 10.5 59.5, 12 63" w={4.8} />
					<Arm side="r" d="M 43 57 C 49 56.5, 51.5 59.5, 50 63" w={4.8} />
				</>
			);
		case "climb1":
			return (
				<>
					<Twig at={[42, 29, 49, 26, 14]} />
					<Arm side="l" d="M 23 26 C 15.5 19.5, 10.5 13, 7 7" />
					<Leg side="l" d="M 24 49 C 17 49.5, 12 47.5, 9 44.5" />
					<Cylinder x={21} y={17} w={23} h={36} grad={grad} />
					<Leg side="r" d="M 32 51 C 28 56.5, 22.5 60.5, 17 62.5" />
					<Arm side="r" d="M 27 35 C 21 39.5, 15 43, 9.5 44.5" />
				</>
			);
		case "climb2":
			return (
				<>
					<Twig at={[42, 28, 49, 25, -14]} />
					<Arm side="l" d="M 23 36 C 17.5 40, 12.5 42.5, 9 44" />
					<Leg side="l" d="M 26 51 C 22 56.5, 18.5 60.5, 15 62.5" />
					<Cylinder x={21} y={16} w={23} h={36} grad={grad} />
					<Leg side="r" d="M 32 48 C 24 49.5, 16.5 48, 10.5 45.5" />
					<Arm side="r" d="M 27 29 C 19 21, 12 13, 6.5 6.5" />
				</>
			);
		case "sit":
		case "talk":
		case "leave": {
			const talks = pose === "talk";
			const leaves = pose === "leave";
			return (
				<>
					<Twig at={leaves ? [42, 31, 49, 27.5, -14] : [42.5, 31, 49.5, 27.5, talks ? 8 : 0]} />
					<Arm side="l" d={leaves ? "M 19.5 41.5 C 13.2 44.5, 11 49.5, 13.2 53.5" : "M 19.5 41 C 13.2 43.5, 11 49, 13.5 53.5"} />
					<Arm
						side="r"
						d={
							leaves
								? "M 42.5 39 C 48.5 34.5, 53.5 28, 55.5 21.5"
								: talks
									? "M 42.5 41.5 C 48.5 40.5, 53 38.5, 56 35.5"
									: "M 42.5 41 C 48.8 43.5, 51 49, 48.5 53.5"
						}
					/>
					<Cylinder {...seated} />
					<Dangling />
					<g class="c-head">
						<Eyes y={talks ? 43.2 : 43.5} lookX={talks ? 0.8 : leaves ? 0.9 : 0} lookY={talks ? -0.3 : 0} />
						{talks ? (
							<g class="c-mouth">
								<path d="M 28.2 49.5 C 28.6 54.4, 34.4 54.4, 34.8 49.5 Z" fill={INK} />
							</g>
						) : (
							<Smile />
						)}
					</g>
				</>
			);
		}
		case "happy":
			return (
				<>
					<Twig at={[42.5, 27, 49.5, 23, -10]} />
					<Leg side="l" d="M 24.5 55 C 21 58.5, 17 61, 14.5 60" />
					<Leg side="r" d="M 37.5 55 C 41 58.5, 45 61, 47.5 60" />
					<Arm side="l" d="M 19.5 36 C 13 31, 8.5 24, 7.5 18" />
					<Arm side="r" d="M 42.5 36 C 49 31, 53.5 24, 54.5 18" />
					<Cylinder {...raised} />
					<g class="c-head">
						<g class="c-eyes">
							<Line d="M 21 38.8 Q 24.5 33.8, 28 38.8" w={3.2} color={CUT} />
							<Line d="M 34 38.8 Q 37.5 33.8, 41 38.8" w={3.2} color={CUT} />
						</g>
						<g class="c-mouth">
							<path d="M 26.8 43.2 C 27.5 49.5, 34.5 49.5, 35.2 43.2 Z" fill={INK} />
						</g>
					</g>
				</>
			);
		case "tumble":
		case "bare":
			return (
				<>
					<Twig at={[42.5, 27, 49.5, 23, -18]} bare={pose === "bare"} />
					<Leg side="l" d="M 24 54 C 19 58.5, 14 61.5, 10.5 59.5" />
					<Leg side="r" d="M 38 54 C 43 58.5, 48 61.5, 51.5 59.5" />
					<Arm side="l" d="M 19.5 36 C 12 30.5, 7 23, 6 16" />
					<Arm side="r" d="M 42.5 36 C 50 30.5, 55 23, 56 16" />
					<Cylinder {...raised} />
					<g class="c-head">
						<Eyes y={37.5} rx={4.6} ry={5} pupil={2.2} />
						<g class="c-mouth">
							<ellipse cx="31" cy="45.8" rx="2.9" ry="3.3" fill={INK} />
						</g>
					</g>
				</>
			);
	}
}
