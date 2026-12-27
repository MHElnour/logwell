import { DomainError } from "./errors";
import { compareBySortKey } from "./sortKey";
import { categoryNameKey } from "./tasks";
import { normalizedText } from "./text";
import type { ID, Section } from "./types";

// Section names: unique per list, compared case-insensitively by the same key as list names.

export function requireSectionName(raw: string): string {
	const name = normalizedText(raw);
	if (name.length === 0) throw new DomainError("InvalidValue", "A section needs a name.");
	return name;
}

export function assertUniqueSectionName(sections: Iterable<Section>, categoryId: ID, name: string, exceptId: ID | null): void {
	const key = categoryNameKey(name);
	for (const s of sections) {
		if (s.categoryId === categoryId && s.id !== exceptId && s.nameKey === key) {
			throw new DomainError("DuplicateName", `A section named "${s.name}" already exists in this list.`);
		}
	}
}

/** One key per list and section name: two sections of one list with the same name share it. */
export function sectionNameKey(s: Section): string {
	return `${s.categoryId}\u0000${s.nameKey}`;
}

/** The sections of one list, in their order (`compareBySortKey`). */
export function sectionsOfList(sections: Iterable<Section>, categoryId: ID): Section[] {
	return [...sections].filter((s) => s.categoryId === categoryId).sort(compareBySortKey);
}
