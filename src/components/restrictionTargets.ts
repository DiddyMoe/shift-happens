import type { RestrictionTarget, RestrictionValues } from "./RestrictionsPanel";
import {
  archiveTemplateRestriction,
  createTemplateRestriction,
  listShiftTemplates,
  listTemplateRestrictions,
  updateTemplateRestriction,
  type ShiftTemplate,
  type TemplateRestriction,
  type TemplateRestrictionData,
} from "../lib/shiftTemplates";
import {
  archivePositionRestriction,
  createPositionRestriction,
  listPositions,
  listPositionRestrictions,
  updatePositionRestriction,
  type Position,
  type PositionRestriction,
  type PositionRestrictionData,
} from "../lib/positionsCoverage";

const positionData = (v: RestrictionValues): PositionRestrictionData => ({
  shift_position_id: v.targetId,
  restriction_type: "cannot_work",
  active_status: v.active_status,
  notes: v.notes,
});
export const positionRestrictions: RestrictionTarget<
  Position,
  PositionRestriction
> = {
  noun: "position",
  sectionId: "position-restrictions",
  listTargets: () => listPositions("all"),
  list: listPositionRestrictions,
  create: (employeeId, values) =>
    createPositionRestriction(employeeId, positionData(values)),
  update: (row, values) => updatePositionRestriction(row, positionData(values)),
  archive: archivePositionRestriction,
  targetOf: (row) => row.shift_position_id,
};

const templateData = (v: RestrictionValues): TemplateRestrictionData => ({
  shift_template_id: v.targetId,
  restriction_type: "cannot_work",
  active_status: v.active_status,
  notes: v.notes,
});
export const templateRestrictions: RestrictionTarget<
  ShiftTemplate,
  TemplateRestriction
> = {
  noun: "shift template",
  sectionId: "template-restrictions",
  listTargets: () => listShiftTemplates("all"),
  list: listTemplateRestrictions,
  create: (employeeId, values) =>
    createTemplateRestriction(employeeId, templateData(values)),
  update: (row, values) => updateTemplateRestriction(row, templateData(values)),
  archive: archiveTemplateRestriction,
  targetOf: (row) => row.shift_template_id,
  swatch: (template) => template.color_hex,
};
