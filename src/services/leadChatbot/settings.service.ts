import Center from '../../models/Center';
import { getCenterByTenant } from '../../utils/centerPolicy';

export type LeadChatbotGlobalSettings = {
  /** Master switch from Center → Lead Chatbot Enabled */
  chatbotEnabled: boolean;
  autoReplyEnabled: boolean;
  followUpsEnabled: boolean;
  tenantId: string | null;
  centerId: string | null;
  centerName: string | null;
};

async function resolveCenter(tenantId?: string | null) {
  if (tenantId?.trim()) {
    const byTenant = await getCenterByTenant(tenantId);
    if (byTenant) return byTenant;
  }
  return Center.findOne({ status: 'active' }).sort({ updatedAt: -1 });
}

function isChatbotMasterEnabled(center: { leadChatbotEnabled?: boolean } | null | undefined) {
  if (center?.leadChatbotEnabled !== undefined) {
    return Boolean(center.leadChatbotEnabled);
  }
  return process.env.LEAD_CHATBOT_ENABLED !== 'false';
}

function serializeSettings(
  center: any,
  tenantId?: string | null
): LeadChatbotGlobalSettings {
  const chatbotEnabled = isChatbotMasterEnabled(center);
  const autoReply =
    chatbotEnabled &&
    center?.leadAutoReplyEnabled !== false &&
    center?.autoAiReply !== false;
  const followUps = chatbotEnabled && center?.leadFollowUpsEnabled !== false;

  return {
    chatbotEnabled,
    autoReplyEnabled: autoReply,
    followUpsEnabled: followUps,
    tenantId: tenantId || (center?.tenantName ?? null),
    centerId: center ? String(center._id) : null,
    centerName: center?.name || null,
  };
}

export async function getLeadChatbotGlobalSettings(
  tenantId?: string | null
): Promise<LeadChatbotGlobalSettings> {
  const center = await resolveCenter(tenantId);
  return serializeSettings(center, tenantId);
}

export async function updateLeadChatbotGlobalSettings(
  tenantId: string | undefined | null,
  patch: { autoReplyEnabled?: boolean; followUpsEnabled?: boolean }
): Promise<LeadChatbotGlobalSettings> {
  const center = await resolveCenter(tenantId);
  if (!center) {
    throw new Error('No center found to save chatbot settings');
  }

  if (!isChatbotMasterEnabled(center)) {
    throw new Error(
      'Lead Chatbot is disabled for this institute. Enable it in Center → Lead Chatbot before using Auto Reply / Follow-ups.'
    );
  }

  if (typeof patch.autoReplyEnabled === 'boolean') {
    center.leadAutoReplyEnabled = patch.autoReplyEnabled;
    center.autoAiReply = patch.autoReplyEnabled;
  }
  if (typeof patch.followUpsEnabled === 'boolean') {
    center.leadFollowUpsEnabled = patch.followUpsEnabled;
  }
  await center.save();

  return serializeSettings(center, tenantId);
}

export async function isGlobalAutoReplyEnabled(tenantId?: string | null) {
  const settings = await getLeadChatbotGlobalSettings(tenantId);
  return settings.autoReplyEnabled;
}

export async function isGlobalFollowUpsEnabled(tenantId?: string | null) {
  const settings = await getLeadChatbotGlobalSettings(tenantId);
  return settings.followUpsEnabled;
}
