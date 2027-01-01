import type { Companion } from "../../../app/settings";
import { useUniqueId } from "../../hooks";
import { acorn } from "./acorn";
import { drop } from "./drop";
import { newt } from "./newt";
import type { Pose } from "./pose";
import { stub } from "./stub";

// The drawings of the companion. They keep their own colors, as they are pictures.

export type { Pose };

/** Who can be drawn: every choice but nobody. */
export type Character = Exclude<Companion, "none">;

type Stops = [offset: string, color: string, opacity?: number][];

const ART: Record<Character, { draw: typeof stub; stops: Stops; across?: boolean; radial?: boolean }> = {
	stub: { draw: stub, across: true, stops: [["0%", "#8B5733"], ["32%", "#B0774B"], ["72%", "#9E673E"], ["100%", "#7B4B2B"]] },
	acorn: { draw: acorn, stops: [["0%", "#AE754A"], ["68%", "#9B663E"], ["100%", "#7B4C2C"]] },
	drop: { draw: drop, radial: true, stops: [["0%", "#87D1FF", 0.93], ["56%", "#53ACF2", 0.91], ["100%", "#3484D4", 0.95]] },
	newt: { draw: newt, stops: [["0%", "#7CC062"], ["68%", "#64A34D"], ["100%", "#4D8439"]] },
};

export function CompanionArt({ who, pose }: { who: Character; pose: Pose }) {
	// Each drawing carries its gradient, as a shared one in a hidden panel would paint nothing.
	const id = useUniqueId("cp-grad");
	const { draw, stops, across, radial } = ART[who];
	const colors = stops.map(([offset, color, opacity]) => <stop offset={offset} stop-color={color} stop-opacity={opacity} />);
	return (
		// A new element for each pose, so nothing set on a part of the last one stays.
		<svg key={pose} class={`cp-art is-${pose}`} viewBox="0 0 64 64" aria-hidden="true">
			<defs>
				{radial === true ? (
					<radialGradient id={id} cx="38%" cy="32%" r="68%" fx="34%" fy="28%">
						{colors}
					</radialGradient>
				) : (
					<linearGradient id={id} x1="0%" y1="0%" x2={across === true ? "100%" : "0%"} y2={across === true ? "0%" : "100%"}>
						{colors}
					</linearGradient>
				)}
			</defs>
			{draw(pose, `url(#${id})`)}
		</svg>
	);
}
