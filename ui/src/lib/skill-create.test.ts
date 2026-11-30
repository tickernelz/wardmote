import { describe, expect, it } from "vitest";
import {
  COMPANY_SKILL_TAGLINE_MAX_LENGTH,
  companySkillCreateSchema,
  type CompanySkillDetail,
} from "@tickernelz/wardmote-shared";
import { ApiError } from "@/api/client";
import {
  buildBlankSkillDraft,
  buildForkSkillDraft,
  clampSkillTagline,
  defaultSkillMarkdown,
  normalizeSkillDraftSlug,
  skillCreateDraftToPayload,
  skillCreateErrorMessage,
  splitCategoryDraft,
} from "./skill-create";

function skill(overrides: Partial<CompanySkillDetail> = {}): CompanySkillDetail {
  return {
    id: "skill-1",
    companyId: "company-1",
    key: "wardmote/demo-skill",
    slug: "demo-skill",
    name: "Demo Skill",
    description: "A demo skill.",
    markdown: "---\nname: Demo Skill\ndescription: Existing\n---\n\n# Demo Skill\n",
    sourceType: "local_path",
    sourceLocator: null,
    sourceRef: null,
    trustLevel: "markdown_only",
    compatibility: "compatible",
    fileInventory: [{ path: "SKILL.md", kind: "skill" }],
    iconUrl: null,
    color: null,
    tagline: "Existing tagline",
    authorName: null,
    homepageUrl: null,
    categories: ["engineering", "review"],
    sharingScope: "company",
    publicShareToken: null,
    forkedFromSkillId: null,
    forkedFromCompanyId: null,
    starCount: 0,
    installCount: 0,
    forkCount: 0,
    currentVersionId: null,
    metadata: null,
    createdAt: new Date("2026-01-01T00:00:00Z"),
    updatedAt: new Date("2026-01-02T00:00:00Z"),
    attachedAgentCount: 0,
    usedByAgents: [],
    editable: true,
    editableReason: null,
    sourceLabel: "Local",
    sourceBadge: "local",
    sourcePath: null,
    currentVersion: null,
    starredByCurrentActor: false,
    existingForks: [],
    ...overrides,
  };
}

describe("skill create helpers", () => {
  it("normalizes slugs and category drafts", () => {
    expect(normalizeSkillDraftSlug("  My Fancy_SKILL!!  ")).toBe("my-fancy-skill");
    expect(splitCategoryDraft(" Review, memory tools, review, , Agent_QA ")).toEqual([
      "Review",
      "memory tools",
      "Agent_QA",
    ]);
  });

  it("keeps commas as draft delimiters while allowing spaces inside category names", () => {
    expect(splitCategoryDraft(" AI Tools, Developer Experience, ai tools,  ")).toEqual([
      "AI Tools",
      "Developer Experience",
    ]);
  });

  it("builds blank drafts with default SKILL.md frontmatter", () => {
    const draft = buildBlankSkillDraft();

    expect(draft.name).toBe("");
    expect(draft.slug).toBe("");
    expect(draft.sharingScope).toBe("company");
    expect(draft.markdown).toContain("name: New Skill");
    expect(draft.markdown).toContain("Describe when agents should use this skill.");
  });

  it("builds fork drafts from the source skill metadata", () => {
    const draft = buildForkSkillDraft(skill({ color: "#123456", folderId: "bundled-folder" }));

    expect(draft.name).toBe("Demo Skill Fork");
    expect(draft.slug).toBe("demo-skill-fork");
    expect(draft.color).toBe("#123456");
    expect(draft.categories).toEqual(["engineering", "review"]);
    expect(draft.forkedFromSkillId).toBe("skill-1");
    expect(draft.forkedFromName).toBe("Demo Skill");
    expect(draft.folderId).toBeNull();
    expect(draft.markdown).toContain("name: Demo Skill Fork");
  });

  it("converts drafts to create payloads with fallback slug and markdown", () => {
    const draft = {
      ...buildBlankSkillDraft(),
      name: "Code Review",
      tagline: "Review repository changes.",
      markdown: "",
      categories: ["review"],
      sharingScope: "private" as const,
    };

    expect(skillCreateDraftToPayload(draft)).toMatchObject({
      name: "Code Review",
      slug: "code-review",
      description: "Review repository changes.",
      tagline: "Review repository changes.",
      categories: ["review"],
      sharingScope: "private",
      forkedFromSkillId: null,
      markdown: defaultSkillMarkdown("Code Review", "Review repository changes."),
    });
  });
});

describe("skill tagline limit", () => {
  const pastedSkill = [
    "---",
    "name: Odoo Diagnose",
    "description: Diagnose Odoo module failures before changing code.",
    "---",
    "",
    "# Odoo Diagnose",
    "",
    "Use this skill when an Odoo module fails to install or upgrade.",
  ].join("\n");

  it("clamps pasted text to one line within the server limit", () => {
    const clamped = clampSkillTagline(pastedSkill);

    expect(pastedSkill.length).toBeGreaterThan(COMPANY_SKILL_TAGLINE_MAX_LENGTH);
    expect(clamped.length).toBeLessThanOrEqual(COMPANY_SKILL_TAGLINE_MAX_LENGTH);
    expect(clamped).not.toMatch(/[\r\n]/);
    expect(clampSkillTagline("Short tagline")).toBe("Short tagline");
  });

  it("does not leave half of a surrogate pair at the cut", () => {
    const clamped = clampSkillTagline("x".repeat(COMPANY_SKILL_TAGLINE_MAX_LENGTH - 1) + "\u{1F600}");

    expect(clamped).toBe("x".repeat(COMPANY_SKILL_TAGLINE_MAX_LENGTH - 1));
  });

  it("never sends a tagline the server schema rejects", () => {
    const payload = skillCreateDraftToPayload({
      ...buildBlankSkillDraft(),
      name: "Odoo Diagnose",
      tagline: pastedSkill,
      markdown: "",
    });

    expect(payload.tagline?.length).toBeLessThanOrEqual(COMPANY_SKILL_TAGLINE_MAX_LENGTH);
    expect(companySkillCreateSchema.safeParse(payload).success).toBe(true);
  });

  it("clamps an over-long source tagline when forking", () => {
    const draft = buildForkSkillDraft(skill({ id: "6f1d0f3e-2b7a-4c1e-9a43-7a0c5d1e2f10", tagline: pastedSkill }));

    expect(draft.tagline.length).toBeLessThanOrEqual(COMPANY_SKILL_TAGLINE_MAX_LENGTH);
    expect(companySkillCreateSchema.safeParse(skillCreateDraftToPayload(draft)).success).toBe(true);
  });
});

describe("skillCreateErrorMessage", () => {
  function rejected(body: Record<string, unknown>) {
    const result = companySkillCreateSchema.safeParse(body);
    if (result.success) throw new Error("expected the schema to reject the body");
    return new ApiError("Validation error", 400, { error: "Validation error", details: result.error.issues });
  }

  it("names the field and the limit the server rejected", () => {
    const error = rejected({ name: "Odoo Diagnose", tagline: "x".repeat(COMPANY_SKILL_TAGLINE_MAX_LENGTH + 1) });

    expect(skillCreateErrorMessage(error)).toBe("Tagline: use at most 120 characters");
  });

  it("reports every rejected field once", () => {
    const error = rejected({ name: "", tagline: "x".repeat(225), categories: [""] });

    expect(skillCreateErrorMessage(error)).toBe(
      "Name: required; Tagline: use at most 120 characters; Categories: required",
    );
  });

  it("keeps other failures readable", () => {
    expect(skillCreateErrorMessage(new ApiError('A company skill with slug "x" already exists.', 409, null)))
      .toBe('A company skill with slug "x" already exists.');
    expect(skillCreateErrorMessage("boom")).toBe("Failed to create skill.");
  });
});
