import type { ComponentChildren } from "preact";
import type { Pose } from "./pose";
import { Line, type Part, Shape } from "./shapes";

// Newt: a moss green newt with a wide flat head and a finned tail.

const MOSS = "#66A54F";
const DARK = "#38642A";
const FIN = "#A1D684";
const INK = "#1B2917";
const SPEC = "#FFFFFF";

/** A leg or a front foot: one connected shape. */
const Limb = ({ is, d }: { is: Part; d: string }) => <Shape is={is} d={d} fill={MOSS} rim={DARK} soft={0.52} />;

const Spot = ({ x, y, r, o = 0.55 }: { x: number; y: number; r: number; o?: number }) => <circle cx={x} cy={y} r={r} fill={DARK} opacity={o} />;

const Skin = ({ d, grad, rim = 0.55 }: { d: string; grad: string; rim?: number }) => (
	<path d={d} fill={grad} stroke={DARK} stroke-width="2.5" stroke-opacity={rim} stroke-linejoin="round" />
);

const Smile = ({ d }: { d: string }) => <Line d={d} color={INK} />;

const EYE = "M -3.1 1.2 Q 0 -3.4, 3.1 1.2";

/** The wide head with the eyes on top; `shut` eyes are the happy ones. */
const Head = ({ x, y, grad, look = 0, lookY = 0, shut, mouth }: { x: number; y: number; grad: string; look?: number; lookY?: number; shut?: boolean; mouth: ComponentChildren }) => {
	const eyes = [x - 9.5, x + 9.5];
	return (
		<g class="c-head">
			{eyes.map((cx) => (
				<circle cx={cx} cy={y - 6.8} r="5.8" fill={MOSS} stroke={DARK} stroke-width="2.5" stroke-opacity="0.55" />
			))}
			<Skin
				grad={grad}
				rim={0.6}
				d={`M ${x - 17} ${y + 0.5} C ${x - 17} ${y - 6.5}, ${x - 9.5} ${y - 8.5}, ${x} ${y - 8.5} C ${x + 9.5} ${y - 8.5}, ${x + 17} ${y - 6.5}, ${x + 17} ${y + 0.5} C ${x + 17} ${y + 6.8}, ${x + 9.5} ${y + 8.8}, ${x} ${y + 8.8} C ${x - 9.5} ${y + 8.8}, ${x - 17} ${y + 6.8}, ${x - 17} ${y + 0.5} Z`}
			/>
			{eyes.map((cx) => (
				<circle cx={cx} cy={y - 6.2} r="5.2" fill={MOSS} />
			))}
			<g class="c-eyes">
				{eyes.map((cx) =>
					shut === true ? (
						<path d={EYE} transform={`translate(${cx} ${y - 6.4})`} fill="none" stroke={INK} stroke-width="3" stroke-linecap="round" />
					) : (
						<>
							<circle cx={cx + look} cy={y - 6.4 + lookY} r="3.6" fill={INK} />
							<circle cx={cx - 1.1 + look} cy={y - 7.7 + lookY} r="1.4" fill={SPEC} />
						</>
					),
				)}
			</g>
			<g class="c-mouth">{mouth}</g>
		</g>
	);
};

const HANGING = "M 22 54.5 C 12 52.5, 4.2 55.8, 3.6 63.8 C 3.2 69.8, 5.2 75.5, 8.2 77.2";

/** Seated: the tail beside the box, the hind legs, the low body and the left front foot. */
const Crouch = ({ grad }: { grad: string }) => (
	<>
		<g class="c-tail">
			<path d={`${HANGING} C 10.4 77.8, 11.2 75.2, 10.4 72.5 C 9.4 69, 9.6 63.8, 12.2 61.2 C 15.2 58.6, 20 59.2, 23 59.4 Z`} fill={FIN} />
			<Line d="M 22.5 55.8 C 14.5 54.8, 7.6 57.2, 7.2 63.8 C 7 68.5, 8.2 73.2, 9.4 75.2" w={3.4} color={MOSS} />
			<Line d={HANGING} opacity={0.45} color={DARK} />
		</g>
		<Limb is="leg-l" d="M 23 52 C 17 52.5, 13 56.5, 13.5 61.2 C 13.8 63.4, 17 63.8, 19.5 63.5 C 21.5 63.8, 24.5 63.4, 24.8 61.2 C 25.2 58.5, 25 55, 24.5 52 Z" />
		<Limb is="leg-r" d="M 41 52 C 47 52.5, 51 56.5, 50.5 61.2 C 50.2 63.4, 47 63.8, 44.5 63.5 C 42.5 63.8, 39.5 63.4, 39.2 61.2 C 38.8 58.5, 39 55, 39.5 52 Z" />
		<g class="c-body">
			<Skin grad={grad} d="M 20 47.5 C 18.5 53, 19.5 62.5, 32 63.4 C 44.5 62.5, 45.5 53, 44 47.5 Z" />
			<Spot x={23.5} y={53.5} r={2.1} />
			<Spot x={40.5} y={53.5} r={2.1} />
		</g>
		<Limb is="arm-l" d="M 22.5 48 C 21 53, 21.5 58, 23 61.5 C 23.2 63.6, 26.2 63.8, 28 63.4 C 29.8 63.8, 31.2 62.2, 30 60.2 C 28 58.2, 26.5 54, 26.5 48.5 Z" />
	</>
);

/** In the air: the curled tail and the upright body, with the limbs between them. */
const Leap = ({ grad, children }: { grad: string; children: ComponentChildren }) => (
	<>
		<g class="c-tail">
			<path d="M 24 49 C 14.5 49, 7.5 44.5, 8 36.8 C 8.4 31.8, 11.5 29.2, 14 31 C 15.8 32.5, 14.8 35.8, 13.5 37.8 C 12.5 39.8, 14 42.8, 17.5 44.2 C 20.5 45.2, 22.8 45, 25 44.5 Z" fill={FIN} />
			<Line d="M 24 47.2 C 16.5 46.8, 11.2 43, 11.5 35.8" w={3.2} color={MOSS} />
		</g>
		{children}
		<g class="c-body">
			<Skin grad={grad} d="M 24 34 C 22 41, 23 51.5, 32 52.8 C 41 51.5, 42 41, 40 34 Z" />
			<Spot x={28.5} y={42} r={2} />
			<Spot x={35.5} y={45} r={2} />
		</g>
	</>
);

const Bulb = ({ x, y }: { x: number; y: number }) => <circle cx={x} cy={y} r="4.2" fill={MOSS} stroke={DARK} stroke-width="2.5" stroke-opacity="0.55" />;

export function newt(pose: Pose, grad: string) {
	switch (pose) {
		case "peek":
			return (
				<>
					<Head x={32} y={54.5} grad={grad} look={0.8} lookY={-0.6} mouth={<Smile d="M 25.5 57.5 Q 32 60.2, 38.5 57.5" />} />
					<Limb is="arm-l" d="M 19.5 59 C 15.5 57.5, 11 58, 9.5 61.5 C 9 63.5, 13.5 64, 16.5 63.2 C 18.5 63.6, 20.5 62, 19.5 59 Z" />
					<Limb is="arm-r" d="M 44.5 59 C 48.5 57.5, 53 58, 54.5 61.5 C 55 63.5, 50.5 64, 47.5 63.2 C 45.5 63.6, 43.5 62, 44.5 59 Z" />
				</>
			);
		case "climb1":
			// Seen from the back, the tail to the right.
			return (
				<>
					<g class="c-tail">
						<path d="M 29.5 43.5 C 29 52.5, 34 59, 43.5 61.8 C 47.2 62.8, 49.5 61, 48.2 58.5 C 46.2 55.2, 41 54.2, 38 50.5 C 35.8 47.8, 35.5 45, 35 43 Z" fill={FIN} />
						<Line d="M 32 43.5 C 32 51, 36.2 56.5, 45.5 59.8" w={3.6} color={MOSS} />
						<Line d="M 29.5 44 C 29.2 52.5, 34 59, 43.5 61.8" opacity={0.45} color={DARK} />
					</g>
					<Limb is="leg-l" d="M 28 41.5 C 23.5 43.5, 20 46.8, 17 50.5 C 14.5 50.2, 13.5 53, 15.8 54.5 C 16 56.8, 19.2 56.8, 20.5 54.8 C 22.8 55.2, 24 52.5, 22.2 51 C 24.5 48.2, 27 46.2, 30 45 Z" />
					<Limb is="leg-r" d="M 36 40 C 40.5 39, 44.5 36.8, 47.8 33.8 C 48.5 31.2, 51.8 31.2, 52.2 33.8 C 54.2 34.8, 53.2 37.8, 50.8 37.8 C 49.8 39.8, 47 39.5, 46.5 37.5 C 43.2 40.5, 39.5 42.8, 35.5 44 Z" />
					<Limb is="arm-l" d="M 27.5 27.5 C 23 24.5, 19.5 20.5, 17.5 16.5 C 14.8 16.2, 14.2 13, 16.8 12.2 C 17.5 9.8, 20.8 10.2, 21.2 12.8 C 23.5 13.5, 23.2 16.5, 21.2 17 C 23.5 20.5, 26.5 23, 29.8 25 Z" />
					<Limb is="arm-r" d="M 36.5 27 C 41.2 28.5, 45 31.5, 48 35 C 50.5 35.2, 51.5 38, 49.2 39.5 C 49 41.8, 45.8 41.8, 44.8 39.8 C 42.5 40, 41.5 37.2, 43.2 36 C 40.8 33.2, 38.2 31.2, 35 30.2 Z" />
					<g class="c-body">
						<Skin grad={grad} d="M 27 21.5 C 24.2 28.5, 25 38, 28.2 45 C 30.2 48.2, 34 48, 36.2 44.8 C 39.2 38.8, 39 28.8, 36.8 21.5 Z" />
						<Spot x={30.2} y={29.5} r={2.3} o={0.68} />
						<Spot x={34.2} y={35.8} r={2.1} o={0.68} />
						<Spot x={31.2} y={41.2} r={1.9} o={0.65} />
					</g>
					<g class="c-head">
						<Bulb x={21.5} y={11.5} />
						<Bulb x={41.5} y={12.2} />
						<g class="c-eyes">
							<circle cx="20.5" cy="10.8" r="2.8" fill={INK} />
							<circle cx="42.5" cy="11.5" r="2.8" fill={INK} />
						</g>
						<Skin grad={grad} rim={0.6} d="M 31.5 6.8 C 39.5 6.8, 44.5 11.2, 43.8 16.5 C 43 21.2, 37.5 23.2, 31.8 23.2 C 26 23.2, 20.5 21.2, 19.8 16.2 C 19 11, 23.5 6.8, 31.5 6.8 Z" />
					</g>
				</>
			);
		case "climb2":
			return (
				<>
					<g class="c-tail">
						<path d="M 34.5 43.5 C 35 52.5, 30 59, 20.5 61.8 C 16.8 62.8, 14.5 61, 15.8 58.5 C 17.8 55.2, 23 54.2, 26 50.5 C 28.2 47.8, 28.5 45, 29 43 Z" fill={FIN} />
						<Line d="M 32 43.5 C 32 51, 27.8 56.5, 18.5 59.8" w={3.6} color={MOSS} />
						<Line d="M 34.5 44 C 34.8 52.5, 30 59, 20.5 61.8" opacity={0.45} color={DARK} />
					</g>
					<Limb is="leg-r" d="M 36 41.5 C 40.5 43.5, 44 46.8, 47 50.5 C 49.5 50.2, 50.5 53, 48.2 54.5 C 48 56.8, 44.8 56.8, 43.5 54.8 C 41.2 55.2, 40 52.5, 41.8 51 C 39.5 48.2, 37 46.2, 34 45 Z" />
					<Limb is="leg-l" d="M 28 40 C 23.5 39, 19.5 36.8, 16.2 33.8 C 15.5 31.2, 12.2 31.2, 11.8 33.8 C 9.8 34.8, 10.8 37.8, 13.2 37.8 C 14.2 39.8, 17 39.5, 17.5 37.5 C 20.8 40.5, 24.5 42.8, 28.5 44 Z" />
					<Limb is="arm-r" d="M 36.5 27.5 C 41 24.5, 44.5 20.5, 46.5 16.5 C 49.2 16.2, 49.8 13, 47.2 12.2 C 46.5 9.8, 43.2 10.2, 42.8 12.8 C 40.5 13.5, 40.8 16.5, 42.8 17 C 40.5 20.5, 37.5 23, 34.2 25 Z" />
					<Limb is="arm-l" d="M 27.5 27 C 22.8 28.5, 19 31.5, 16 35 C 13.5 35.2, 12.5 38, 14.8 39.5 C 15 41.8, 18.2 41.8, 19.2 39.8 C 21.5 40, 22.5 37.2, 20.8 36 C 23.2 33.2, 25.8 31.2, 29 30.2 Z" />
					<g class="c-body">
						<Skin grad={grad} d="M 37 21.5 C 39.8 28.5, 39 38, 35.8 45 C 33.8 48.2, 30 48, 27.8 44.8 C 24.8 38.8, 25 28.8, 27.2 21.5 Z" />
						<Spot x={33.8} y={29.5} r={2.3} o={0.68} />
						<Spot x={29.8} y={35.8} r={2.1} o={0.68} />
						<Spot x={32.8} y={41.2} r={1.9} o={0.65} />
					</g>
					<g class="c-head">
						<Bulb x={22.5} y={12.2} />
						<Bulb x={42.5} y={11.5} />
						<g class="c-eyes">
							<circle cx="21.5" cy="11.5" r="2.8" fill={INK} />
							<circle cx="43.5" cy="10.8" r="2.8" fill={INK} />
						</g>
						<Skin grad={grad} rim={0.6} d="M 32.5 6.8 C 40.5 6.8, 45 11, 44.2 16.2 C 43.5 21.2, 38 23.2, 32.2 23.2 C 26.5 23.2, 21 21.2, 20.2 16.5 C 19.5 11.2, 24.5 6.8, 32.5 6.8 Z" />
					</g>
				</>
			);
		case "sit":
			return (
				<>
					<Crouch grad={grad} />
					<Limb is="arm-r" d="M 41.5 48 C 43 53, 42.5 58, 41 61.5 C 40.8 63.6, 37.8 63.8, 36 63.4 C 34.2 63.8, 32.8 62.2, 34 60.2 C 36 58.2, 37.5 54, 37.5 48.5 Z" />
					<Head x={32} y={41.5} grad={grad} mouth={<Smile d="M 24.5 44.8 Q 32 47.8, 39.5 44.8" />} />
				</>
			);
		case "talk":
			return (
				<>
					<Crouch grad={grad} />
					<Limb is="arm-r" d="M 41 48.5 C 45.5 49.5, 49.5 51, 52.5 53.5 C 55 53.8, 55.2 57, 52.5 57.5 C 51 59.5, 47.8 58.5, 47.8 56 C 45 54.2, 42.5 53, 39.5 52.5 Z" />
					<Head x={32.5} y={41} grad={grad} look={0.9} lookY={-0.3} mouth={<path d="M 27 44 C 28 49, 36 49, 37 44 Z" fill={INK} />} />
				</>
			);
		case "leave":
			return (
				<>
					<Crouch grad={grad} />
					<Limb is="arm-r" d="M 41 49.5 C 46.5 45.5, 50.5 40.5, 52.5 35.2 C 55.2 35, 55.5 31.8, 53 31 C 52.2 28.8, 49 29.2, 48.5 31.8 C 46.2 32.5, 46.5 35.2, 48.2 35.8 C 46 39.8, 43 43.2, 39.2 46.2 Z" />
					<Head x={31.5} y={41.5} grad={grad} look={1} mouth={<Smile d="M 24.5 44.8 Q 31.5 47.8, 38.5 44.8" />} />
				</>
			);
		case "happy":
			return (
				<>
					<Leap grad={grad}>
						<Limb is="leg-l" d="M 26 49 C 22 51.5, 18.5 54.5, 16.5 57.5 C 14.2 57.8, 14 60.8, 16.5 61.5 C 17.5 63.5, 20.8 62.5, 21.2 60.2 C 23.2 59.8, 23.5 57.2, 21.8 56.2 C 24 54.2, 26.5 52.8, 28.5 52 Z" />
						<Limb is="leg-r" d="M 38 49 C 42 51.5, 45.5 54.5, 47.5 57.5 C 49.8 57.8, 50 60.8, 47.5 61.5 C 46.5 63.5, 43.2 62.5, 42.8 60.2 C 40.8 59.8, 40.5 57.2, 42.2 56.2 C 40 54.2, 37.5 52.8, 35.5 52 Z" />
						<Limb is="arm-l" d="M 25 38 C 19.5 34.5, 14.8 30, 12.2 25.5 C 9.5 25.2, 9 22, 11.5 21.2 C 12.2 18.8, 15.5 19.2, 16 21.8 C 18.2 22.5, 18 25.2, 16.2 25.8 C 18.8 29.2, 22.5 32.5, 26.8 34.8 Z" />
						<Limb is="arm-r" d="M 39 38 C 44.5 34.5, 49.2 30, 51.8 25.5 C 54.5 25.2, 55 22, 52.5 21.2 C 51.8 18.8, 48.5 19.2, 48 21.8 C 45.8 22.5, 46 25.2, 47.8 25.8 C 45.2 29.2, 41.5 32.5, 37.2 34.8 Z" />
					</Leap>
					<Head x={32} y={27.5} grad={grad} shut mouth={<path d="M 26 29.8 C 27.2 35.8, 36.8 35.8, 38 29.8 Z" fill={INK} />} />
				</>
			);
		case "tumble":
		case "bare":
			return (
				<>
					<Leap grad={grad}>
						<Limb is="leg-l" d="M 26 49 C 21.5 51.5, 17.5 54.5, 15.5 58 C 13.2 58.2, 13 61.2, 15.5 62 C 16.5 64, 19.8 63, 20.2 60.8 C 22.2 60.2, 22.5 57.8, 20.8 56.8 C 23.2 54.5, 26 53, 28.5 52 Z" />
						<Limb is="leg-r" d="M 38 49 C 42.5 51.5, 46.5 54.5, 48.5 58 C 50.8 58.2, 51 61.2, 48.5 62 C 47.5 64, 44.2 63, 43.8 60.8 C 41.8 60.2, 41.5 57.8, 43.2 56.8 C 40.8 54.5, 38 53, 35.5 52 Z" />
						<Limb is="arm-l" d="M 25 38 C 19 34.5, 14 29.5, 11.2 24.5 C 8.5 24.2, 8 21, 10.5 20.2 C 11.2 17.8, 14.5 18.2, 15 20.8 C 17.2 21.5, 17 24.2, 15.2 24.8 C 18 28.8, 22 32.2, 26.8 34.8 Z" />
						<Limb is="arm-r" d="M 39 38 C 45 34.5, 50 29.5, 52.8 24.5 C 55.5 24.2, 56 21, 53.5 20.2 C 52.8 17.8, 49.5 18.2, 49 20.8 C 46.8 21.5, 47 24.2, 48.8 24.8 C 46 28.8, 42 32.2, 37.2 34.8 Z" />
					</Leap>
					<Head x={32} y={28} grad={grad} lookY={-0.5} mouth={<ellipse cx="32" cy="31.5" rx="3.0" ry="3.2" fill={INK} />} />
				</>
			);
	}
}
