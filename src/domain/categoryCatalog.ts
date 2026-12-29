import type { Category } from './types'

export type PresetGroup = 'work' | 'life' | 'finance' | 'extended'

export interface PresetCategory {
  slug: string
  zh: string
  en: string
  group: PresetGroup
  accent: NonNullable<Category['accent']>
  cueZh: string
  cueEn: string
  boundaryZh: string
  boundaryEn: string
  aliases: readonly string[]
}

export const CORE_PRESET_CATEGORIES: readonly PresetCategory[] = [
  {
    slug: 'idea',
    zh: '灵感与想法',
    en: 'Ideas',
    group: 'work',
    accent: 'catIdea',
    cueZh: '突发脑洞、跨界点子、选题火花、尚未立项的念头',
    cueEn: 'stray sparks, cross-domain concepts, rough pitches, uncommitted thoughts',
    boundaryZh: '已有明确领域语境的构思优先归对应领域，无主闪念才归 idea',
    boundaryEn: 'domain-specific plans belong in that domain; unattached sparks go to idea',
    aliases: ['灵感', '想法', '点子', '脑洞', '创意', '念头', '灵感想法', '奇思妙想', 'ideas', 'inspiration', 'brainstorm'],
  },
  {
    slug: 'reflection',
    zh: '思考与复盘',
    en: 'Thinking & Reflection',
    group: 'life',
    accent: 'catIdea',
    cueZh: '深度思考、随想感悟、阶段复盘、决策理由、自我觉察、情绪记录',
    cueEn: 'deep thoughts, personal reflection, reviews, decision rationale, self-awareness',
    boundaryZh: '向内自省、复盘和情绪体会归 reflection，向外发散的脑洞归 idea',
    boundaryEn: 'inward reflection and reviews go to reflection; outward brainstorms go to idea',
    aliases: ['思考', '复盘', '随想', '反思', '随笔', '日记', '心情', '情绪记录', '自我成长', '感悟', '个人复盘', 'journal', 'thoughts', 'diary', 'growth', 'mindset'],
  },
  {
    slug: 'life',
    zh: '生活日常',
    en: 'Daily Life',
    group: 'life',
    accent: 'catPending',
    cueZh: '日常片段、随手见闻、居家维修、家务收纳、租房装修、车辆保养、养宠绿植',
    cueEn: 'everyday moments, errands, home upkeep, chores, repairs, housing, pets',
    boundaryZh: '日常随记、居家维护与琐事归 life，专门的做菜探店归 food，家人育儿归 family',
    boundaryEn: 'everyday life and home upkeep go to life; recipes/dining go to food; parenting goes to family',
    aliases: ['日常', '生活', '生活片段', '居家', '居家日常', '生活琐事', '家务', '家居', '装修', '维修', '日常记录', 'home', 'daily', 'daily-life', 'living', 'lifestyle'],
  },
  {
    slug: 'work',
    zh: '工作事务',
    en: 'Work',
    group: 'work',
    accent: 'catProject',
    cueZh: '职场执行、会议纪要、排期交付、临床排班、教学教务、办案执行、求职面试',
    cueEn: 'job tasks, meetings, schedules, team delivery, clinical/legal/teaching ops, career',
    boundaryZh: '在岗执行、职场协作与求职归 work，自主创业或个体门店经营归 business',
    boundaryEn: 'employment tasks and career go to work; independent business/clients go to business',
    aliases: ['工作', '办公', '职场', '工作安排', '工作任务', '会议', '会议纪要', '周报', '业务进展', '项目进展', '职业', '职业发展', '求职', '面试', 'office', 'career', 'meetings', 'job'],
  },
  {
    slug: 'business',
    zh: '经营与客户',
    en: 'Business & Clients',
    group: 'work',
    accent: 'catProject',
    cueZh: '创业构想落地、客户沟通、报价订单、选品供应链、门店运营、自由职业接单',
    cueEn: 'entrepreneurship, clients, quotes, orders, supply chain, store ops, freelancing',
    boundaryZh: '面向客户交易、商业模式与自主经营归 business，日常流水报销归 finance',
    boundaryEn: 'clients and business operations go to business; bills and receipts go to finance',
    aliases: ['商业', '经营', '商业经营', '创业', '客户', '客户沟通', '生意', '门店经营', '商务', '接单', '副业经营', 'clients', 'operations', 'startup', 'sales'],
  },
  {
    slug: 'study',
    zh: '学习与研究',
    en: 'Study & Research',
    group: 'work',
    accent: 'catIdea',
    cueZh: '课程笔记、考试备考、错题教案、外语教程、科研文献、实验异常、病例判例、技术深研',
    cueEn: 'courses, exams, lesson plans, languages, academic papers, lab notes, deep tech study',
    boundaryZh: '系统习得与专业钻研归 study，泛读观影书摘归 reading，常用工具命令收集归 tools',
    boundaryEn: 'structured study and research go to study; leisure reading/media go to reading; reusable utilities go to tools',
    aliases: ['学习', '学习笔记', '课程', '备考', '科研', '研究', '学术', '实验记录', '文献', '论文', '技术研究', '教案', '错题', 'learning', 'education', 'academic', 'course'],
  },
  {
    slug: 'creation',
    zh: '创作与表达',
    en: 'Creation',
    group: 'work',
    accent: 'catProject',
    cueZh: '写作草稿、自媒体选题脚本、新闻采编、插画版画、设计构思、摄影剪辑、个人独立作品',
    cueEn: 'writing drafts, creator scripts, journalism, design, illustration, photography, indie works',
    boundaryZh: '原创内容产出与个人作品归 creation，受托商业排期交付归 work，纯收藏鉴赏归 hobbies',
    boundaryEn: 'original creative output goes to creation; employer delivery goes to work; collecting goes to hobbies',
    aliases: ['创作', '写作', '文案', '脚本', '设计', '绘画', '插画', '版画', '摄影', '自媒体', '采编', '作品', '内容创作', '创作表达', 'creative', 'writing', 'design', 'art', 'content'],
  },
  {
    slug: 'reading',
    zh: '阅读与影音',
    en: 'Reading & Media',
    group: 'life',
    accent: 'catIdea',
    cueZh: '读书摘录、书评影评、播客长文笔记、看展观剧感受、书单片单、金句收藏',
    cueEn: 'book excerpts, reviews, podcasts, articles, films, exhibitions, quotes',
    boundaryZh: '文化内容输入与摘录归 reading，考试教材与科研文献归 study',
    boundaryEn: 'cultural reading and media go to reading; textbooks and papers go to study',
    aliases: ['阅读', '读书', '读书笔记', '阅读笔记', '书摘', '书单', '影评', '观影', '播客', '影音', '观展', '摘抄', '金句', 'reading-media', 'books', 'media', 'knowledge'],
  },
  {
    slug: 'finance',
    zh: '财务与账单',
    en: 'Finance & Bills',
    group: 'finance',
    accent: 'catFail',
    cueZh: '日常记账、报销发票、预算、借贷税费、水电账单、消费比价、购物清单与保修',
    cueEn: 'spending, receipts, reimbursements, budgets, bills, tax, purchase comparisons, warranties',
    boundaryZh: '日常收支、报销凭证与消费决策归 finance，资本市场与资产配置研究归 investing',
    boundaryEn: 'daily cashflow and bills go to finance; market investing goes to investing',
    aliases: ['财务', '记账', '账单', '开销', '消费', '消费记录', '报销', '发票', '收支', '预算', '财务消费', '钱款', 'money', 'expenses', 'bills', 'budget'],
  },
  {
    slug: 'investing',
    zh: '投资与资产',
    en: 'Investing',
    group: 'finance',
    accent: 'catProject',
    cueZh: '股票基金、宏观研报、财报分析、标的跟踪、持仓逻辑、交易复盘、资产配置',
    cueEn: 'stocks, funds, macro research, earnings, thesis, portfolio review, asset allocation',
    boundaryZh: '面向投资标的研判与持仓复盘归 investing，日常花销与报销归 finance',
    boundaryEn: 'market thesis and portfolio go to investing; daily spending goes to finance',
    aliases: ['投资', '理财', '投资理财', '股票', '基金', '投研', '持仓', '资产配置', '量化', '交易复盘', 'invest', 'portfolio', 'markets', 'wealth'],
  },
  {
    slug: 'health',
    zh: '健康与运动',
    en: 'Health & Fitness',
    group: 'life',
    accent: 'catProject',
    cueZh: '症状时间线、就医医嘱、用药体检、康复睡眠、健身跑步训练日志、减脂控糖',
    cueEn: 'symptoms, doctor visits, meds, checkups, sleep, workouts, running, nutrition goals',
    boundaryZh: '医疗健康、体能训练与医嘱控糖归 health，单纯口味美食与菜谱归 food',
    boundaryEn: 'medical care and workouts go to health; leisure cooking and dining go to food',
    aliases: ['健康', '医疗', '就医', '病历', '体检', '用药', '医嘱', '运动', '健身', '跑步', '训练', '体能', '减脂', '睡眠', 'fitness', 'medical', 'workout', 'wellness'],
  },
  {
    slug: 'family',
    zh: '家庭与育儿',
    en: 'Family & Parenting',
    group: 'life',
    accent: 'catPending',
    cueZh: '育儿成长、子女学业与家校沟通、长辈照护、伴侣亲属相处、家庭决策与纪念',
    cueEn: 'parenting, school updates, eldercare, partner and relatives, family milestones',
    boundaryZh: '聚焦家人照护与亲子关系归 family，房屋维修家务归 life，非亲属朋友归 people',
    boundaryEn: 'relatives and parenting go to family; housing goes to life; friends/network go to people',
    aliases: ['家庭', '育儿', '亲子', '带娃', '家人', '父母', '伴侣', '长辈照护', '家庭育儿', 'parenting', 'kids', 'relatives'],
  },
  {
    slug: 'food',
    zh: '饮食与探店',
    en: 'Food & Dining',
    group: 'life',
    accent: 'catPending',
    cueZh: '菜谱做法、下厨心得、本地餐厅探店、咖啡茶酒品鉴、外卖回购、食材采购',
    cueEn: 'recipes, cooking notes, restaurants, coffee/tea/wine tasting, groceries',
    boundaryZh: '本地吃喝与烹饪归 food，跨城旅途与综合路线归 travel，医嘱饮食归 health',
    boundaryEn: 'cooking and local dining go to food; trips go to travel; medical diets go to health',
    aliases: ['饮食', '美食', '菜谱', '做饭', '下厨', '探店', '餐厅', '咖啡', '茶酒', '吃喝', '厨房', 'dining', 'cooking', 'recipes', 'drinks'],
  },
  {
    slug: 'travel',
    zh: '旅行与出行',
    en: 'Travel & Outings',
    group: 'life',
    accent: 'catPending',
    cueZh: '行程攻略、机酒预订、打包清单、路线风险、出差行程、交通路书与旅途见闻',
    cueEn: 'itineraries, flights/hotels, packing lists, routes, business trips, travelogues',
    boundaryZh: '离开日常地点的行程见闻归 travel，本地餐厅打卡归 food，机酒报销凭证归 finance',
    boundaryEn: 'trips and routes go to travel; local dining goes to food; reimbursement bills go to finance',
    aliases: ['旅行', '旅游', '出行', '行程', '攻略', '游记', '出差', '露营路线', '周边游', 'trips', 'trip', 'outings', 'itinerary'],
  },
  {
    slug: 'people',
    zh: '人际与社交',
    en: 'People & Social',
    group: 'life',
    accent: 'catIdea',
    cueZh: '人物档案、采访对象、朋友往来、礼物偏好、生日纪念、聚会饭局、人情备忘',
    cueEn: 'people profiles, interviewees, friends, gift preferences, gatherings, social notes',
    boundaryZh: '核心围绕具体人物与社交关系归 people，亲属育儿归 family，商业客户归 business',
    boundaryEn: 'friends and contacts go to people; relatives go to family; business clients go to business',
    aliases: ['人际', '社交', '人脉', '朋友', '聚会', '人际社交', '人物档案', '送礼', '人情', 'relationships', 'social', 'contacts', 'friends'],
  },
  {
    slug: 'hobbies',
    zh: '兴趣与收藏',
    en: 'Hobbies & Collections',
    group: 'life',
    accent: 'catIdea',
    cueZh: '藏品目录与成色（胶片/黑胶/模型/谷子/文玩）、游戏、手作园艺、户外装备、同好',
    cueEn: 'collections, gear specs, gaming, crafts, gardening, hobbyist logs',
    boundaryZh: '偏兴趣玩乐、器材与收藏归 hobbies，偏对外原创作品归 creation',
    boundaryEn: 'collecting and leisure hobbies go to hobbies; creative publishing goes to creation',
    aliases: ['兴趣', '爱好', '收藏', '兴趣收藏', '兴趣爱好', '手作', '游戏', '园艺', '胶片', '模型', '器材', 'hobby', 'collections', 'gaming', 'crafts'],
  },
  {
    slug: 'admin-legal',
    zh: '证件与法务',
    en: 'Documents & Legal',
    group: 'finance',
    accent: 'catFail',
    cueZh: '证件办理、社保医保、户口房产、合同协议归档、维权取证、版权授权、年检公证',
    cueEn: 'IDs, visas, insurance, social security, contracts, compliance, copyright, disputes',
    boundaryZh: '公共办理、证件续期与正式契约维权归 admin-legal，律师日常办案排期归 work',
    boundaryEn: 'official paperwork and contracts go to admin-legal; daily legal work goes to work',
    aliases: ['证件', '法务', '政务', '政务法务', '合同', '协议', '维权', '保险', '保单', '社保', '签证', '手续', '办理', '版权', 'admin', 'legal', 'documents', 'contracts'],
  },
  {
    slug: 'tools',
    zh: '工具与资源',
    en: 'Tools & Resources',
    group: 'work',
    accent: 'catProject',
    cueZh: '软件配置、命令脚本、Prompt、网站书签、效率工作流、维修师傅与供应商名录',
    cueEn: 'software setup, CLI snippets, prompts, bookmarks, workflows, service contacts',
    boundaryZh: '可复用的工具方法与外部资源索引归 tools，底层原理深研归 study',
    boundaryEn: 'reusable tools and resource links go to tools; deep technical study goes to study',
    aliases: ['工具', '资源', '工具资源', '效率工具', '软件配置', '代码片段', '命令', '脚本', '书签', '网址', 'tools-resources', 'resources', 'tech', 'snippets', 'workflow'],
  },
] as const

export const EXTENDED_PRESET_CATEGORIES: readonly PresetCategory[] = [
  {
    slug: 'research',
    zh: '科研与文献',
    en: 'Research',
    group: 'extended',
    accent: 'catIdea',
    cueZh: '学术文献精读、实验参数与异常记录、课题进展、审稿意见、论文写作',
    cueEn: 'papers, experiments, anomalies, thesis, peer reviews, lab records',
    boundaryZh: '独立拆分科研课题时启用，否则与课程学习共用 study',
    boundaryEn: 'optional split for dedicated academic/lab research',
    aliases: ['科研文献', '实验', '课题', 'lab', 'science'],
  },
  {
    slug: 'shopping',
    zh: '购物与心愿单',
    en: 'Shopping & Wishlist',
    group: 'extended',
    accent: 'catPending',
    cueZh: '种草心愿单、商品参数对比、尺码型号、订单物流、退换货清单',
    cueEn: 'wishlists, product comparisons, sizing, orders, returns',
    boundaryZh: '需要把购物种草与日常记账分开时启用',
    boundaryEn: 'optional split from finance for shopping and wishlists',
    aliases: ['购物', '购物清单', '种草', '心愿单', '比价', '买买买', 'wishlist'],
  },
  {
    slug: 'pets',
    zh: '宠物记录',
    en: 'Pets',
    group: 'extended',
    accent: 'catPending',
    cueZh: '猫狗喂养、驱虫疫苗、体重变化、行为训练、宠物医院记录',
    cueEn: 'pet feeding, vaccines, vet visits, training, pet milestones',
    boundaryZh: '养宠高频记录时启用，否则归入 life',
    boundaryEn: 'optional split from life for pet care',
    aliases: ['宠物', '猫狗', '养猫', '养狗', '毛孩子', 'pet'],
  },
  {
    slug: 'community',
    zh: '公益与社群',
    en: 'Community',
    group: 'extended',
    accent: 'catProject',
    cueZh: '志愿者活动、公益捐赠、邻里社区事务、俱乐部与同好组织',
    cueEn: 'volunteering, charity, neighborhood affairs, clubs and civic groups',
    boundaryZh: '参与社区公益或社群运营时启用',
    boundaryEn: 'optional category for community and volunteering',
    aliases: ['公益', '社群', '志愿者', '社区', '邻里', 'volunteer'],
  },
  {
    slug: 'faith',
    zh: '信仰与修习',
    en: 'Faith & Practice',
    group: 'extended',
    accent: 'catIdea',
    cueZh: '经文研读、祷告、禅修静坐、宗教仪式与精神修习笔记',
    cueEn: 'scripture, prayer, meditation practice, rituals, spiritual notes',
    boundaryZh: '宗教或长期精神修习时启用',
    boundaryEn: 'optional category for religious or spiritual practice',
    aliases: ['信仰', '灵修', '祷告', '经文', '禅修', 'spiritual'],
  },
] as const

export const ALL_PRESET_CATEGORIES: readonly PresetCategory[] = [
  ...CORE_PRESET_CATEGORIES,
  ...EXTENDED_PRESET_CATEGORIES,
]

const PRESET_BY_SLUG = new Map<string, PresetCategory>(
  ALL_PRESET_CATEGORIES.map((preset) => [preset.slug, preset]),
)

const DISALLOWED_NEW_NAMES = new Set([
  '其他', '其它', '杂记', '杂项', '综合', '未分类', '待整理', '临时', '备忘', '记录', '笔记',
  '待办', '待办事项', '计划', '安排', '日程', '进度', '总结', '汇总',
  '语音', '图片', '照片', '截图', '视频', '文本', '音频', '文件',
  'other', 'others', 'misc', 'general', 'uncategorized', 'unsorted', 'inbox',
  'note', 'notes', 'memo', 'todo', 'todos', 'task', 'tasks', 'plan', 'plans',
  'audio', 'voice', 'image', 'photo', 'screenshot', 'video', 'text',
])

const TRAILING_NOISE_RE = /(?:相关的?|类|类别|分类|笔记|记录|进展|进度|安排|计划|总结|备忘|清单|事项)$/

export function normalizeCategoryKey(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[\u3000\s_]+/g, ' ')
    .replace(/[「」『』“”"'`（）()【】[\]·•,，。!?！？:：;；/\\]+/g, '')
    .trim()
}

export function getPresetCategory(slug: string): PresetCategory | undefined {
  return PRESET_BY_SLUG.get(slug.trim().toLowerCase())
}

export function presetLabel(preset: PresetCategory, lang: 'zh' | 'en'): string {
  return lang === 'en' ? preset.en : preset.zh
}

export function createCategoryFromPreset(preset: PresetCategory, lang: 'zh' | 'en', createdAt: string): Category {
  const otherLabel = lang === 'en' ? preset.zh : preset.en
  return {
    slug: preset.slug,
    label: presetLabel(preset, lang),
    aliases: [...new Set([otherLabel, ...preset.aliases])],
    usageCount: 0,
    accent: preset.accent,
    createdAt,
  }
}

function matchPresetByName(raw: string, suppressed: ReadonlySet<string>): PresetCategory | undefined {
  const key = normalizeCategoryKey(raw)
  if (!key) return undefined
  const stripped = key.replace(TRAILING_NOISE_RE, '').trim()
  const candidates = stripped && stripped !== key ? [key, stripped] : [key]

  for (const preset of ALL_PRESET_CATEGORIES) {
    if (suppressed.has(preset.slug)) continue
    const names = [preset.slug, preset.zh, preset.en, ...preset.aliases].map(normalizeCategoryKey)
    if (candidates.some((candidate) => names.includes(candidate))) return preset
  }
  return undefined
}

function matchExistingCategory(
  slugRaw: string,
  labelRaw: string | undefined,
  existing: readonly Category[],
): Category | undefined {
  const slugKey = slugRaw.trim().toLowerCase()
  if (slugKey) {
    const bySlug = existing.find((category) => category.slug.toLowerCase() === slugKey)
    if (bySlug) return bySlug
  }
  const needles = [labelRaw, slugRaw]
    .filter((value): value is string => !!value?.trim())
    .flatMap((value) => {
      const normalized = normalizeCategoryKey(value)
      const stripped = normalized.replace(TRAILING_NOISE_RE, '').trim()
      return stripped && stripped !== normalized ? [normalized, stripped] : normalized ? [normalized] : []
    })
  if (!needles.length) return undefined

  for (const category of existing) {
    if (needles.includes(normalizeCategoryKey(category.label))) return category
  }
  for (const category of existing) {
    const aliases = category.aliases.map(normalizeCategoryKey)
    if (needles.some((needle) => aliases.includes(needle))) return category
  }
  return undefined
}

export function slugifyCategoryName(label: string): string {
  const cleaned = label
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/[^a-z0-9\u4e00-\u9fff-]/g, '')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
  return cleaned || `cat-${crypto.randomUUID().slice(0, 8)}`
}

export interface ResolvedClassificationCategory {
  slug: string
  toSave?: Category
}

export function resolveClassificationCategory(
  proposedSlug: string | undefined,
  proposedLabel: string | undefined,
  existing: readonly Category[],
  suppressedSlugs: ReadonlySet<string>,
  lang: 'zh' | 'en',
  now: string,
): ResolvedClassificationCategory {
  const rawSlug = proposedSlug?.trim() ?? ''
  const rawLabel = proposedLabel?.trim() || undefined
  if (!rawSlug && !rawLabel) return { slug: '' }

  const existingHit = matchExistingCategory(rawSlug, rawLabel, existing)
  if (existingHit) return { slug: existingHit.slug }

  const presetBySlug = rawSlug ? getPresetCategory(rawSlug) : undefined
  if (presetBySlug && !suppressedSlugs.has(presetBySlug.slug)) {
    return {
      slug: presetBySlug.slug,
      toSave: createCategoryFromPreset(presetBySlug, lang, now),
    }
  }

  const presetByName =
    (rawLabel ? matchPresetByName(rawLabel, suppressedSlugs) : undefined) ??
    (rawSlug ? matchPresetByName(rawSlug, suppressedSlugs) : undefined)
  if (presetByName) {
    return {
      slug: presetByName.slug,
      toSave: createCategoryFromPreset(presetByName, lang, now),
    }
  }

  if (presetBySlug && suppressedSlugs.has(presetBySlug.slug)) {
    return { slug: '' }
  }

  const label = (rawLabel ?? rawSlug).trim()
  const normLabel = normalizeCategoryKey(label)
  const normSlug = normalizeCategoryKey(rawSlug)
  if (!normLabel || DISALLOWED_NEW_NAMES.has(normLabel) || (normSlug && DISALLOWED_NEW_NAMES.has(normSlug))) {
    return { slug: '' }
  }

  let slug = slugifyCategoryName(rawSlug || label)
  if (suppressedSlugs.has(slug)) {
    return { slug: '' }
  }
  while (existing.some((category) => category.slug === slug) || PRESET_BY_SLUG.has(slug)) {
    slug = `${slug}-custom`
  }

  return {
    slug,
    toSave: {
      slug,
      label,
      aliases: [],
      usageCount: 0,
      createdAt: now,
    },
  }
}

export function formatPresetCatalogForPrompt(
  existing: readonly Category[],
  suppressedSlugs: ReadonlySet<string>,
  lang: 'zh' | 'en',
): string {
  const activeSlugs = new Set(existing.map((category) => category.slug))
  const dormant = CORE_PRESET_CATEGORIES.filter(
    (preset) => !activeSlugs.has(preset.slug) && !suppressedSlugs.has(preset.slug),
  )
  if (dormant.length === 0) return ''
  return dormant
    .map((preset) =>
      lang === 'en'
        ? `- ${preset.slug}:${preset.en} (${preset.cueEn}; boundary: ${preset.boundaryEn})`
        : `- ${preset.slug}:${preset.zh}（${preset.cueZh}；边界：${preset.boundaryZh}）`,
    )
    .join('\n')
}
