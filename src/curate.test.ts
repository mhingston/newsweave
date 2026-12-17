import { describe, expect, it } from "vitest";
import { MAX_GROUP_ITEMS, splitOversizedGroups, type CuratableItem, type StoryGroup } from "./curate.js";

const item = (id: string, feedId = "feed"): CuratableItem => ({
  id, feedId, title: `Title ${id}`, url: `https://${feedId}.example.com/${id}`, kind: "fanout",
  summary: { summary: id, keyPoints: ["one", "two", "three"], relevance: 1, novelty: 0 },
});

describe("splitOversizedGroups", () => {
  it("leaves groups within the item cap untouched", () => {
    const items = ["a", "b", "c"].map((id) => item(id));
    const groups: StoryGroup[] = [{ itemIds: ["a", "b", "c"], headline: "Pair", summary: "s", keyPoints: [], score: 0.5 }];
    expect(splitOversizedGroups(groups, items)).toEqual(groups);
  });

  it("caps an oversized group and emits overflow items as singletons", () => {
    const ids = Array.from({ length: 8 }, (_, index) => `i${index}`);
    const items = ids.map((id) => item(id));
    const groups: StoryGroup[] = [{ itemIds: ids, headline: "Broad theme", summary: "s", keyPoints: [], score: 0.7 }];

    const result = splitOversizedGroups(groups, items);

    expect(result[0]!.itemIds).toEqual(ids.slice(0, MAX_GROUP_ITEMS));
    expect(result.slice(1).map((group) => group.itemIds)).toEqual(ids.slice(MAX_GROUP_ITEMS).map((id) => [id]));
    const allIds = result.flatMap((group) => group.itemIds);
    expect(allIds.sort()).toEqual([...ids].sort());
  });

  it("keeps the group's score on the retained cluster and gives singletons item scores", () => {
    const ids = Array.from({ length: 6 }, (_, index) => `s${index}`);
    const items = ids.map((id) => item(id));
    const result = splitOversizedGroups([{ itemIds: ids, headline: "H", summary: "s", keyPoints: [], score: 0.9 }], items);
    expect(result[0]!.score).toBe(0.9);
    expect(result[1]!.score).toBeCloseTo(0.7);
    expect(result[1]!.headline).toBe("Title s5");
  });
});
