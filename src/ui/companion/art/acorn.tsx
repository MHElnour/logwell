import type { Pose } from "./pose";
import { GlintEyes, Line, type Part, Shape } from "./shapes";

// Acorn: the round stub with a light face and a sprout leaf.

const DARK = "#734729";
const CUT = "#F0D8B2";
const INK = "#3B2214";
const LEAF = "#58B848";
const FLAT = "#A66D42";

const Limb = ({ is, d }: { is: Part; d: string }) => <Shape is={is} d={d} fill={DARK} />;

const EYES = { rx: 3.6, ry: 4.2, glint: 1.4, dx: 1.1, dy: 1.3, ink: INK, light: CUT };

const Sprout = ({ x, y, rot }: { x: number; y: number; rot: number }) => (
	<g transform={`translate(${x} ${y}) rotate(${rot})`}>
		<g class="c-leaf">
			<Line d="M 0 1 Q 1 -6, 4.5 -10" color={DARK} w={3.2} />
			<path d="M 2.5 -7 C 1.5 -15.5, 11.5 -19, 19 -13.5 C 16 -5, 8.2 -2.4, 2.5 -7 Z" fill={LEAF} />
			<Line d="M 5.5 -8.2 Q 10.5 -11.4, 15 -11.8" color={CUT} w={2.6} opacity={0.6} />
		</g>
	</g>
);

const Rings = ({ at: [cx, cy, rx, ry] }: { at: [number, number, number, number] }) => (
	<>
		<Line d={`M ${cx - rx * 0.72} ${cy - ry * 0.14} A ${rx * 0.74} ${ry * 0.72} 0 0 1 ${cx + rx * 0.72} ${cy - ry * 0.14}`} color={FLAT} w={2.6} opacity={0.32} />
		<Line d={`M ${cx - rx * 0.36} ${cy - ry * 0.48} A ${rx * 0.4} ${ry * 0.36} 0 0 1 ${cx + rx * 0.36} ${cy - ry * 0.48}`} color={FLAT} w={2.6} opacity={0.3} />
	</>
);

const Bark = ({ x, y, w, h, rx, grad }: { x: number; y: number; w: number; h: number; rx: number; grad: string }) => (
	<rect x={x} y={y} width={w} height={h} rx={rx} fill={grad} stroke={DARK} stroke-width="2.6" stroke-opacity="0.7" />
);

const Cut = ({ x, y, w, h }: { x: number; y: number; w: number; h: number }) => <rect x={x} y={y} width={w} height={h} rx="11.5" fill={CUT} />;

const Cheeks = ({ l, r, y }: { l: number; r: number; y: number }) => (
	<>
		<ellipse cx={l} cy={y} rx="2.7" ry="1.6" fill={FLAT} opacity="0.28" />
		<ellipse cx={r} cy={y} rx="2.7" ry="1.6" fill={FLAT} opacity="0.28" />
	</>
);

const Smile = ({ d }: { d: string }) => (
	<g class="c-mouth">
		<Line d={d} color={INK} w={2.6} />
	</g>
);

const Dangling = () => (
	<>
		<Limb is="leg-l" d="M 21 59.5 C 19.8 64, 19.6 68.5, 20.8 70.8 C 21.8 72, 26.2 71.8, 27 69.8 C 27.8 67.5, 27.2 63, 26.5 59.5 Z" />
		<Limb is="leg-r" d="M 43 59.5 C 44.2 64, 44.4 68.5, 43.2 70.8 C 42.2 72, 37.8 71.8, 37 69.8 C 36.2 67.5, 36.8 63, 37.5 59.5 Z" />
	</>
);

export function acorn(pose: Pose, grad: string) {
	switch (pose) {
		case "peek":
			return (
				<>
					<Sprout x={34} y={32} rot={-4} />
					<g class="c-body">
						<path
							d="M 11.5 64 L 12 44 C 12.2 34, 18.5 29.5, 32 29.5 C 45.5 29.5, 51.8 34, 52 44 L 52.5 64 Z"
							fill={grad}
							stroke={DARK}
							stroke-width="2.6"
							stroke-opacity="0.7"
							stroke-linejoin="round"
						/>
						<path d="M 16.5 64 L 16.5 47 C 16.5 38.5, 22 35, 32 35 C 42 35, 47.5 38.5, 47.5 47 L 47.5 64 Z" fill={CUT} />
						<Rings at={[32, 48.5, 14, 12]} />
					</g>
					<g class="c-head">
						<Cheeks l={19.5} r={44.5} y={54.5} />
						<GlintEyes {...EYES} l={24.3} r={41.3} y={49.7} />
					</g>
					<Limb is="arm-l" d="M 9 63.5 C 8 58.5, 10.5 54, 15 54.2 C 19.2 54.5, 21 58.5, 19.5 63.5 Z" />
					<Limb is="arm-r" d="M 55 63.5 C 56 58.5, 53.5 54, 49 54.2 C 44.8 54.5, 43 58.5, 44.5 63.5 Z" />
				</>
			);
		case "climb1":
			// Seen from behind: a plain back and no face.
			return (
				<>
					<Sprout x={35} y={20.5} rot={14} />
					<Limb is="leg-l" d="M 19 47 C 17.5 53, 17.5 59, 19 61.8 C 20.5 63.8, 25.8 63.2, 26.5 60.5 C 27.2 57, 26.2 51, 25.8 47 Z" />
					<Limb is="leg-r" d="M 38 44 C 39.5 49, 41.2 53.5, 44.8 54.5 C 48.2 55.5, 50.5 51.5, 48.5 48 C 46.5 44.5, 43.5 42.5, 41 42 Z" />
					<Limb is="arm-l" d="M 20 29 C 13.5 23.5, 10.8 15.5, 13.8 10.2 C 16 6.8, 21.8 9, 21.2 14.5 C 20.8 19.2, 23 23, 25.5 25 Z" />
					<Limb is="arm-r" d="M 45.5 34 C 52 37.5, 55 43.5, 52 48 C 49.5 51.2, 44.5 49.2, 44.2 44.2 C 44 40.5, 43.2 37.5, 42.8 35.5 Z" />
					<g class="c-body">
						<Bark x={13} y={19.5} w={38} h={33} rx={14} grad={grad} />
						<Line d="M 25 27.5 Q 24 35, 25.5 42.5" w={2.8} opacity={0.5} color={DARK} />
						<Line d="M 38.5 30.5 Q 39.5 37.5, 38 44" w={2.8} opacity={0.45} color={DARK} />
					</g>
				</>
			);
		case "climb2":
			return (
				<>
					<Sprout x={29} y={20.5} rot={-22} />
					<Limb is="leg-r" d="M 45 47 C 46.5 53, 46.5 59, 45 61.8 C 43.5 63.8, 38.2 63.2, 37.5 60.5 C 36.8 57, 37.8 51, 38.2 47 Z" />
					<Limb is="leg-l" d="M 26 44 C 24.5 49, 22.8 53.5, 19.2 54.5 C 15.8 55.5, 13.5 51.5, 15.5 48 C 17.5 44.5, 20.5 42.5, 23 42 Z" />
					<Limb is="arm-r" d="M 44 29 C 50.5 23.5, 53.2 15.5, 50.2 10.2 C 48 6.8, 42.2 9, 42.8 14.5 C 43.2 19.2, 41 23, 38.5 25 Z" />
					<Limb is="arm-l" d="M 18.5 34 C 12 37.5, 9 43.5, 12 48 C 14.5 51.2, 19.5 49.2, 19.8 44.2 C 20 40.5, 20.8 37.5, 21.2 35.5 Z" />
					<g class="c-body">
						<Bark x={13} y={19.5} w={38} h={33} rx={14} grad={grad} />
						<Line d="M 25.5 30.5 Q 24.5 37.5, 26 44" w={2.8} opacity={0.45} color={DARK} />
						<Line d="M 39 27.5 Q 40 35, 38.5 42.5" w={2.8} opacity={0.5} color={DARK} />
					</g>
				</>
			);
		case "sit":
			return (
				<>
					<Sprout x={34} y={30.5} rot={0} />
					<Limb is="arm-l" d="M 17 44 C 10.5 46.5, 7.5 52.5, 9.8 56.8 C 11.8 60.2, 16.5 58.2, 17.8 53.2 Z" />
					<Limb is="arm-r" d="M 47 44 C 53.5 46.5, 56.5 52.5, 54.2 56.8 C 52.2 60.2, 47.5 58.2, 46.2 53.2 Z" />
					<g class="c-body">
						<Bark x={11.5} y={29.5} w={41} h={34} rx={14.5} grad={grad} />
						<Line d="M 15.5 39 Q 14.5 46, 15.5 53" opacity={0.35} color={DARK} w={2.6} />
						<Line d="M 48.5 39 Q 49.5 46, 48.5 53" opacity={0.35} color={DARK} w={2.6} />
						<Cut x={16.5} y={35.5} w={31} h={25} />
						<Rings at={[32, 48.5, 14, 11]} />
					</g>
					<Dangling />
					<g class="c-head">
						<Cheeks l={19.5} r={44.5} y={53.8} />
						<GlintEyes {...EYES} l={23.5} r={40.5} y={50} />
						<Smile d="M 29.2 54.6 Q 32 57.3, 34.8 54.6" />
					</g>
				</>
			);
		case "talk":
			return (
				<>
					<Sprout x={36} y={30} rot={9} />
					<Limb is="arm-l" d="M 17 44.5 C 11 47, 8.2 52.5, 10.5 56.8 C 12.2 59.8, 16.8 58, 18 53.2 Z" />
					<Limb is="arm-r" d="M 46.5 44.5 C 52.5 42.5, 58 44, 58.2 48.5 C 58.4 52.5, 52.5 53.2, 46.5 51.2 Z" />
					<g class="c-body">
						<Bark x={12} y={29.5} w={40.5} h={34} rx={14.5} grad={grad} />
						<Cut x={17.5} y={35.5} w={31} h={25} />
						<Rings at={[33, 48.5, 14, 11]} />
					</g>
					<Dangling />
					<g class="c-head">
						<Cheeks l={20.5} r={45.5} y={53.2} />
						<GlintEyes {...EYES} l={25.3} r={42.3} y={49.2} />
						<g class="c-mouth">
							<path d="M 29.6 53.5 C 29.6 58, 36.4 58, 36.4 53.5 Z" fill={INK} />
						</g>
					</g>
				</>
			);
		case "leave":
			return (
				<>
					<Sprout x={31.5} y={30} rot={-14} />
					<Limb is="arm-l" d="M 15.5 45 C 9.8 48.5, 7.8 54, 10.5 57.5 C 12.8 60.2, 17 58, 17.8 53 Z" />
					<Limb is="arm-r" d="M 45.5 43 C 51.5 39, 57 32, 54.5 27.2 C 52.2 23.5, 46.8 26, 45.5 32 C 44.8 35.5, 44 38, 43.2 40 Z" />
					<g class="c-body">
						<Bark x={11} y={29.5} w={39} h={34} rx={14.5} grad={grad} />
						<Cut x={17} y={35.5} w={29.5} h={24.5} />
						<Rings at={[31.8, 48, 13, 10.8]} />
					</g>
					<Dangling />
					<g class="c-head">
						<Cheeks l={20.5} r={44.2} y={53.5} />
						<GlintEyes {...EYES} l={25.5} r={41.5} y={49.8} />
						<Smile d="M 30 54.2 Q 33 57, 36 54.2" />
					</g>
				</>
			);
		case "happy":
			return (
				<>
					<Sprout x={33.5} y={16.5} rot={-8} />
					<Limb is="leg-l" d="M 20 46 C 17 51, 14 55.5, 15.5 58.5 C 17 61, 22.5 59.5, 24.5 55.5 C 26 52.5, 26 49, 25.5 46 Z" />
					<Limb is="leg-r" d="M 44 46 C 47 51, 50 55.5, 48.5 58.5 C 47 61, 41.5 59.5, 39.5 55.5 C 38 52.5, 38 49, 38.5 46 Z" />
					<Limb is="arm-l" d="M 16.5 32.5 C 10.5 28.5, 5.5 21.5, 8.2 16.8 C 10.5 13, 15.8 15.5, 17.2 21.5 C 18 25, 19 27.5, 20 29 Z" />
					<Limb is="arm-r" d="M 47.5 32.5 C 53.5 28.5, 58.5 21.5, 55.8 16.8 C 53.5 13, 48.2 15.5, 46.8 21.5 C 46 25, 45 27.5, 44 29 Z" />
					<g class="c-body">
						<Bark x={12.5} y={15.5} w={39} h={34.5} rx={14.5} grad={grad} />
						<Cut x={17} y={21.5} w={30} h={25} />
						<Rings at={[32, 34.5, 13.5, 11]} />
					</g>
					<g class="c-head">
						<Cheeks l={19.5} r={44.5} y={40} />
						<g class="c-eyes">
							<Line d="M 20 36.2 Q 23.5 31.2, 27 36.2" w={3.2} color={INK} />
							<Line d="M 37 36.2 Q 40.5 31.2, 44 36.2" w={3.2} color={INK} />
						</g>
						<g class="c-mouth">
							<path d="M 27.2 39.2 C 27.8 45.8, 36.2 45.8, 36.8 39.2 Z" fill={INK} />
						</g>
					</g>
				</>
			);
		case "tumble":
		case "bare":
			return (
				<>
					{pose === "tumble" && <Sprout x={33.5} y={16.5} rot={-18} />}
					<Limb is="leg-l" d="M 19.5 46 C 14.5 50.5, 10.5 55, 12 58.5 C 13.8 61, 19.5 59.5, 22.5 55.2 C 24.5 52, 24.8 49, 24.2 46 Z" />
					<Limb is="leg-r" d="M 44.5 46 C 49.5 50.5, 53.5 55, 52 58.5 C 50.2 61, 44.5 59.5, 41.5 55.2 C 39.5 52, 39.2 49, 39.8 46 Z" />
					<Limb is="arm-l" d="M 16.5 32 C 9.5 27.5, 4.5 20, 7.5 15.2 C 10 11.5, 15.5 14.2, 17 20.5 C 17.8 24.2, 18.8 27, 20 28.8 Z" />
					<Limb is="arm-r" d="M 47.5 32 C 54.5 27.5, 59.5 20, 56.5 15.2 C 54 11.5, 48.5 14.2, 47 20.5 C 46.2 24.2, 45.2 27, 44 28.8 Z" />
					<g class="c-body">
						<Bark x={12} y={16} w={40} h={34} rx={14.5} grad={grad} />
						<Cut x={16.8} y={21.8} w={30.4} h={25} />
						<Rings at={[32, 34.8, 13.8, 11]} />
					</g>
					<g class="c-head">
						<GlintEyes {...EYES} l={23.2} r={40.8} y={35.2} rx={4.4} ry={5} glint={1.7} dx={1.4} dy={1.8} />
						<g class="c-mouth">
							<ellipse cx="32" cy="42.2" rx="3.0" ry="3.4" fill={INK} />
						</g>
					</g>
				</>
			);
	}
}
