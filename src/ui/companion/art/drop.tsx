import type { ComponentChildren } from "preact";
import type { Pose } from "./pose";
import { GlintEyes, Shape } from "./shapes";

// Drop: a drop of well water, with no arms while it climbs.

const ARM = "#53ACF2";
const RIM = "#2B77C6";
const GLOW = "#B8E3FF";
const SPEC = "#FFFFFF";
const INK = "#153459";

const Arm = ({ side, d }: { side: "l" | "r"; d: string }) => <Shape is={`arm-${side}`} d={d} fill={ARM} rim={RIM} soft={0.55} />;

const Feet = ({ l, r }: { l: string; r: string }) => (
	<>
		<Shape is="leg-l" d={l} fill={RIM} />
		<Shape is="leg-r" d={r} fill={RIM} />
	</>
);

const Dangling = () => (
	<Feet
		l="M 23.5 60 C 21.8 63.8, 21.2 68.2, 22.8 70.6 C 24 72, 27.6 71.6, 28 69.2 C 28.4 66.5, 27.8 62.8, 27 60 Z"
		r="M 40.5 60 C 42.2 63.8, 42.8 68.2, 41.2 70.6 C 40 72, 36.4 71.6, 36 69.2 C 35.6 66.5, 36.2 62.8, 37 60 Z"
	/>
);

/** The water: its shape, the light in it and the shine on it. */
const Body = ({ d, glow, shine, w = 4.2, grad, children }: { d: string; glow?: [string, number]; shine: [string, number]; w?: number; grad: string; children?: ComponentChildren }) => (
	<g class="c-body">
		<path d={d} fill={grad} stroke={RIM} stroke-width="2.6" stroke-opacity="0.72" stroke-linejoin="round" />
		{children}
		{glow !== undefined && <path d={glow[0]} fill={GLOW} opacity={glow[1]} />}
		<path d={shine[0]} fill="none" stroke={SPEC} stroke-width={w} stroke-linecap="round" opacity={shine[1]} />
	</g>
);

const EYES = { rx: 4.1, ry: 4.9, glint: 1.55, dx: 1.3, dy: 1.7, ink: INK, light: SPEC };

const Smile = ({ d }: { d: string }) => (
	<g class="c-mouth">
		<path d={d} fill="none" stroke={INK} stroke-width="2.6" stroke-linecap="round" />
	</g>
);

const Open = ({ cx, cy, rx, ry }: { cx: number; cy: number; rx: number; ry: number }) => (
	<g class="c-mouth">
		<ellipse cx={cx} cy={cy} rx={rx} ry={ry} fill={INK} />
	</g>
);

export function drop(pose: Pose, grad: string) {
	switch (pose) {
		case "peek":
			return (
				<>
					<Body
						grad={grad}
						d="M 32 24 C 35 24, 44.5 34.5, 49.5 46 C 52 52, 52.5 58.5, 52 64 L 12 64 C 11.5 58.5, 12 52, 14.5 46 C 19.5 34.5, 29 24, 32 24 Z"
						shine={["M 25.5 35.5 C 21.8 40, 19.2 45.5, 18.8 50.5", 0.9]}
					/>
					<g class="c-head">
						<GlintEyes {...EYES} l={24.3} r={41.3} y={51.7} />
					</g>
				</>
			);
		case "climb1":
			// Stretched up.
			return (
				<>
					<Feet
						l="M 25 54 C 23.5 58, 23 61.5, 25 63 C 27 64, 29.8 62.5, 29.8 60 C 29.8 57.5, 29 55, 28 54 Z"
						r="M 39 54 C 40.5 58, 41 61.5, 39 63 C 37 64, 34.2 62.5, 34.2 60 C 34.2 57.5, 35 55, 36 54 Z"
					/>
					<Body
						grad={grad}
						d="M 32 4.5 C 35 4.5, 41.5 16, 44 28 C 46 37.5, 44.5 47.5, 42 53 C 39.8 57.5, 36.2 59, 32 59 C 27.8 59, 24.2 57.5, 22 53 C 19.5 47.5, 18 37.5, 20 28 C 22.5 16, 29 4.5, 32 4.5 Z"
						glow={["M 23.5 48 C 26 53.5, 38 53.5, 40.5 48 C 37.5 55.5, 26.5 55.5, 23.5 48 Z", 0.76]}
						shine={["M 27.5 15 C 24.5 21, 23 28.5, 23.2 35.5", 0.9]}
						w={4}
					/>
					<g class="c-head">
						<GlintEyes {...EYES} l={26} r={38} y={31.2} />
						<Open cx={32} cy={39.5} rx={2.2} ry={2.2} />
					</g>
				</>
			);
		case "climb2":
			// Bunched up.
			return (
				<>
					<Feet
						l="M 20 52 C 18.5 56, 18.5 59.5, 21 60.8 C 23.5 61.8, 27 60.5, 27.2 58 C 27.5 55.5, 26 53, 24.5 52 Z"
						r="M 44 52 C 45.5 56, 45.5 59.5, 43 60.8 C 40.5 61.8, 37 60.5, 36.8 58 C 36.5 55.5, 38 53, 39.5 52 Z"
					/>
					<Body
						grad={grad}
						d="M 32 19 C 36 19, 46.5 26, 51.5 35.5 C 55.5 43.5, 52 55.5, 32 56 C 12 55.5, 8.5 43.5, 12.5 35.5 C 17.5 26, 28 19, 32 19 Z"
						glow={["M 17 46.5 C 21 52.5, 43 52.5, 47 46.5 C 42.5 54.2, 21.5 54.2, 17 46.5 Z", 0.76]}
						shine={["M 24.5 28 C 20 31.5, 17 36, 16.8 40.5", 0.9]}
					/>
					<g class="c-head">
						<GlintEyes {...EYES} l={22.5} r={41.5} y={40.2} />
						<Smile d="M 29.5 46.5 Q 32 48.2, 34.5 46.5" />
					</g>
				</>
			);
		case "sit":
			return (
				<>
					<Arm side="l" d="M 15.5 45 C 10.5 47, 9 51.5, 11.5 54 C 13.8 56, 17 53.8, 17.5 50 Z" />
					<Arm side="r" d="M 48.5 45 C 53.5 47, 55 51.5, 52.5 54 C 50.2 56, 47 53.8, 46.5 50 Z" />
					<Body
						grad={grad}
						d="M 32 13 C 35 13, 44 25.5, 49.4 38.5 C 53.8 49, 51 62.5, 32 63.5 C 13 62.5, 10.2 49, 14.6 38.5 C 20 25.5, 29 13, 32 13 Z"
						glow={["M 18.5 52.5 C 22 58.5, 42 58.5, 45.5 52.5 C 41.5 60.5, 22.5 60.5, 18.5 52.5 Z", 0.78]}
						shine={["M 25.5 25 C 21.8 30, 19 35.8, 18.5 41.5", 0.92]}
						w={4.4}
					/>
					<Dangling />
					<g class="c-head">
						<GlintEyes {...EYES} l={23.2} r={40.8} y={46.5} />
						<Smile d="M 29.5 52 Q 32 54.2, 34.5 52" />
					</g>
				</>
			);
		case "talk":
			return (
				<>
					<Arm side="l" d="M 15.5 45 C 10.5 47, 9 51.5, 11.5 54 C 13.8 56, 17 53.8, 17.5 50 Z" />
					<Arm side="r" d="M 47.5 43.5 C 53 40.5, 58 41.8, 58.2 45.8 C 58.4 49.5, 53 50.5, 47.5 48.5 Z" />
					<Body
						grad={grad}
						d="M 34.2 13.5 C 37.2 14, 44.8 26, 49.6 38.5 C 54 49, 51 62.5, 32 63.5 C 13 62.5, 10.4 49, 15 38.5 C 20.5 26, 31.2 13, 34.2 13.5 Z"
						glow={["M 18.5 52.5 C 22 58.5, 42 58.5, 45.5 52.5 C 41.5 60.5, 22.5 60.5, 18.5 52.5 Z", 0.78]}
						shine={["M 26.8 25 C 22.8 30, 19.8 35.8, 19.2 41.5", 0.92]}
						w={4.4}
					/>
					<Dangling />
					<g class="c-head">
						<GlintEyes {...EYES} l={25} r={42.3} y={45.7} />
						<Open cx={33} cy={52.4} rx={2.7} ry={3} />
					</g>
				</>
			);
		case "leave":
			return (
				<>
					<Arm side="l" d="M 14.5 45.5 C 9.8 47.5, 8.5 51.8, 11 54.2 C 13.2 56, 16.2 53.8, 16.8 50 Z" />
					<Arm side="r" d="M 46.5 42.5 C 52.5 38.5, 57.5 31.8, 55 27.5 C 52.5 23.8, 47.5 27.5, 46 34 Z" />
					<Body
						grad={grad}
						d="M 34.5 13.5 C 37.5 14, 44.5 26, 48.8 38.5 C 52.8 49, 49.8 62.5, 31.2 63.5 C 12.2 62.5, 9.8 49, 14.8 38.5 C 20 26, 31.5 13, 34.5 13.5 Z"
						glow={["M 17.5 52.5 C 21 58.5, 40.5 58.5, 44 52.5 C 40 60.5, 21.5 60.5, 17.5 52.5 Z", 0.78]}
						shine={["M 27.2 25 C 22.8 30, 19.8 35.8, 19.2 41.5", 0.92]}
					/>
					<Dangling />
					<g class="c-head">
						<GlintEyes {...EYES} l={24.8} r={41.5} y={46.2} />
						<Smile d="M 29.8 52 Q 32.5 54.2, 35.2 52" />
					</g>
				</>
			);
		case "happy":
			return (
				<>
					<Feet
						l="M 21 51.5 C 18 55, 15.5 58.5, 17 60.8 C 18.8 62.5, 23 61, 25 58 C 26.5 55.5, 26 53, 25 51.5 Z"
						r="M 43 51.5 C 46 55, 48.5 58.5, 47 60.8 C 45.2 62.5, 41 61, 39 58 C 37.5 55.5, 38 53, 39 51.5 Z"
					/>
					<Arm side="l" d="M 16.5 36.5 C 10.5 33, 6.2 26.5, 9 22.5 C 11.5 19, 16.2 22.5, 17.8 28.5 Z" />
					<Arm side="r" d="M 47.5 36.5 C 53.5 33, 57.8 26.5, 55 22.5 C 52.5 19, 47.8 22.5, 46.2 28.5 Z" />
					<Body
						grad={grad}
						d="M 32 6.5 C 35 6.5, 43.5 19, 48.5 31.5 C 52.5 42, 49.5 54, 32 54.8 C 14.5 54, 11.5 42, 15.5 31.5 C 20.5 19, 29 6.5, 32 6.5 Z"
						glow={["M 19 45 C 22.5 50.8, 41.5 50.8, 45 45 C 41 52.5, 23 52.5, 19 45 Z", 0.78]}
						shine={["M 26 18.5 C 22.5 23.5, 20 29, 19.5 34.5", 0.92]}
					>
						<circle cx="45" cy="11.5" r="2.8" fill={ARM} />
					</Body>
					<g class="c-head">
						<g class="c-eyes">
							<path d="M 19.5 39.5 Q 23.5 34, 27.5 39.5" fill="none" stroke={INK} stroke-width="3.2" stroke-linecap="round" />
							<path d="M 36.5 39.5 Q 40.5 34, 44.5 39.5" fill="none" stroke={INK} stroke-width="3.2" stroke-linecap="round" />
						</g>
						<g class="c-mouth">
							<path d="M 27.2 42.8 C 28 49.2, 36 49.2, 36.8 42.8 Z" fill={INK} />
						</g>
					</g>
				</>
			);
		case "tumble":
		case "bare":
			return (
				<>
					<Feet
						l="M 23 53 C 20 57, 17.5 60.5, 19.5 62.5 C 21.5 63.8, 25 61.5, 26.5 58 Z"
						r="M 41 53 C 44 57, 46.5 60.5, 44.5 62.5 C 42.5 63.8, 39 61.5, 37.5 58 Z"
					/>
					<Arm side="l" d="M 18 35 C 11.5 31.5, 7.5 25.5, 10.5 21.5 C 13 18.5, 17.5 22, 19 28 Z" />
					<Arm side="r" d="M 46 35 C 52.5 31.5, 56.5 25.5, 53.5 21.5 C 51 18.5, 46.5 22, 45 28 Z" />
					<Body
						grad={grad}
						d="M 32 4.5 C 35 4.5, 43 18, 47.5 31.5 C 51 42.5, 48 56, 32 57 C 16 56, 13 42.5, 16.5 31.5 C 21 18, 29 4.5, 32 4.5 Z"
						glow={["M 19.5 46.5 C 23 52, 41 52, 44.5 46.5 C 40.5 54, 23.5 54, 19.5 46.5 Z", 0.78]}
						shine={["M 26.5 16.5 C 23 22, 20.5 28, 20 34.5", 0.92]}
					/>
					<g class="c-head">
						<GlintEyes {...EYES} l={23.5} r={40.5} y={39.5} rx={4.5} ry={5.3} glint={1.75} dx={1.5} dy={2} />
						<Open cx={32} cy={47.2} rx={3} ry={3.4} />
					</g>
				</>
			);
	}
}
