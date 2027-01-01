// The shapes the characters share. A class `c-…` marks a part that moves.

export type Part = "arm-l" | "arm-r" | "leg-l" | "leg-r";

export const Line = ({ d, color, w = 2.5, opacity }: { d: string; color: string; w?: number; opacity?: number }) => (
	<path d={d} fill="none" stroke={color} stroke-width={w} stroke-linecap="round" stroke-linejoin="round" opacity={opacity} />
);

/** An arm, a leg or a foot in one shape, with its rim when it has one. */
export const Shape = ({ is, d, fill, rim, soft }: { is: Part; d: string; fill: string; rim?: string; soft?: number }) => (
	<g class={`c-${is}`}>
		<path d={d} fill={fill} stroke={rim} stroke-width={rim === undefined ? undefined : 2.5} stroke-opacity={soft} stroke-linejoin="round" />
	</g>
);

/** Two eyes, each with its glint up and to the left. */
export const GlintEyes = (p: { l: number; r: number; y: number; rx: number; ry: number; glint: number; dx: number; dy: number; ink: string; light: string }) => (
	<g class="c-eyes">
		{[p.l, p.r].map((x) => (
			<>
				<ellipse cx={x} cy={p.y} rx={p.rx} ry={p.ry} fill={p.ink} />
				<circle cx={x - p.dx} cy={p.y - p.dy} r={p.glint} fill={p.light} />
			</>
		))}
	</g>
);
