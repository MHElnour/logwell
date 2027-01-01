// What comes off a companion that is knocked off: a leaf that sails down, and the splash of the drop.

export function LooseLeaf() {
	return (
		<svg width="16" height="16" viewBox="0 0 24 24">
			<path d="M 3 19 Q 6 13, 9 10" fill="none" stroke="#5B351D" stroke-width="2.6" stroke-linecap="round" />
			<path d="M 6 12 C 5 4, 14 1.5, 20 7 C 17.5 14, 10.5 16, 6 12 Z" fill="#58B848" />
			<path d="M 9 10.8 Q 13 8.2, 16.5 8" fill="none" stroke="#F0D8B2" stroke-width="2" stroke-linecap="round" opacity="0.6" />
		</svg>
	);
}

/** Its bottom middle is at 30, 30. */
export function Splash() {
	return (
		<svg width="60" height="34" viewBox="0 0 60 34" overflow="visible">
			<ellipse cx="30" cy="30" rx="14" ry="4" fill="none" stroke="#53ACF2" stroke-width="1.5" />
			<path d="M 15 30 Q 20 19, 22 15 Q 25 22, 30 13 Q 35 22, 38 15 Q 40 19, 45 30 Z" fill="#53ACF2" fill-opacity="0.88" stroke="#2B77C6" stroke-width="1.4" stroke-linejoin="round" />
			{[[6, 20], [13, 9], [24, 3], [37, 5], [48, 11], [55, 21]].map(([x, y]) => (
				<circle cx={x} cy={y} r="2.3" fill="#53ACF2" stroke="#2B77C6" stroke-width="0.6" />
			))}
		</svg>
	);
}
