import type { LayoutMode, MapDoc, Sheet, Topic } from '../types'
import { uid } from './tree'

/** 模板节点构造：标题 + 子节点 + 额外字段（备注 / 任务 / 图标等） */
function t(title: string, children: Topic[] = [], extra: Partial<Topic> = {}): Topic {
  return { id: uid(), title, children, ...extra }
}

function docOf(title: string, structure: LayoutMode, root: Topic): MapDoc {
  const sheet: Sheet = { id: uid(), title: '画布 1', structure, root }
  return { sheets: [sheet], activeSheetId: sheet.id }
}

export interface TemplateDef {
  id: string
  name: string
  desc: string
  /** 卡片上的示意图标 */
  icon: string
  /** 卡片强调色 */
  accent: string
  structure: LayoutMode
  build(): MapDoc
}

export const TEMPLATES: TemplateDef[] = [
  {
    id: 'blank',
    name: '空白脑图',
    desc: '从中心主题开始自由发散',
    icon: '🗺️',
    accent: '#2f6fed',
    structure: 'logical-right',
    build: () => docOf('画布 1', 'logical-right', t('中心主题', [t('主题 1'), t('主题 2'), t('主题 3')])),
  },
  {
    id: 'weekly',
    name: '周报',
    desc: '本周进展 / 问题风险 / 下周计划',
    icon: '📅',
    accent: '#2563eb',
    structure: 'logical-right',
    build: () =>
      docOf(
        '画布 1',
        'logical-right',
        t('本周工作（第 1 周）', [
          t('✅ 本周完成', [
            t('需求评审与拆解', [], { task: { done: true } }),
            t('接口联调', [], { task: { done: true } }),
          ]),
          t('🚧 进行中', [
            t('性能优化专项', [], { task: { progress: 60, assignee: '我', due: '2026-01-10' } }),
            t('埋点数据核对', [], { task: { progress: 30, due: '2026-01-09' } }),
          ]),
          t('⚠️ 问题与风险', [t('依赖第三方接口不稳定', [], { icon: '⚠️' }), t('测试环境数据缺失')]),
          t('📌 下周计划', [
            t('完成性能优化并出报告', [], { task: { assignee: '我', due: '2026-01-14' } }),
            t('补齐核心链路用例', [], { task: { due: '2026-01-15' } }),
          ]),
        ]),
      ),
  },
  {
    id: 'reading',
    name: '读书笔记',
    desc: '核心观点 / 金句 / 行动清单',
    icon: '📖',
    accent: '#15803d',
    structure: 'mindmap',
    build: () =>
      docOf(
        '画布 1',
        'mindmap',
        t('《书名》', [
          t('一句话总结', [t('用一句话概括这本书在讲什么')]),
          t('核心观点', [t('观点 1', [t('支撑论据 / 案例')]), t('观点 2'), t('观点 3')]),
          t('金句摘录', [t('摘录原文，标注页码')]),
          t('对我的启发', [t('能用在什么场景')]),
          t('行动清单', [
            t('读完当天写 300 字复盘', [], { task: { assignee: '我', due: '2026-01-12' } }),
            t('把方法用到当前项目', [], { task: { progress: 20 } }),
          ]),
        ]),
      ),
  },
  {
    id: 'project',
    name: '项目拆解',
    desc: '目标 / 里程碑 / 模块 / 风险',
    icon: '🧩',
    accent: '#7c3aed',
    structure: 'logical-right',
    build: () =>
      docOf(
        '画布 1',
        'logical-right',
        t('项目名称', [
          t('目标与范围', [t('业务目标'), t('不在范围内的事项')]),
          t('里程碑', [
            t('M1 需求冻结', [], { task: { done: true, due: '2026-01-05' } }),
            t('M2 开发完成', [], { task: { progress: 40, due: '2026-01-22' } }),
            t('M3 提测验收', [], { task: { due: '2026-02-02' } }),
          ]),
          t('模块拆解', [t('前端'), t('后端'), t('数据与埋点'), t('测试')]),
          t('依赖与风险', [t('依赖团队', [t('待确认接口人')]), t('风险项', [t('排期冲突')])]),
          t('交付物', [t('产品文档 / 技术方案 / 测试报告')]),
        ]),
      ),
  },
  {
    id: 'okr',
    name: 'OKR 目标',
    desc: '目标 / 关键结果 / 行动项',
    icon: '🎯',
    accent: '#ea580c',
    structure: 'logical-right',
    build: () =>
      docOf(
        '画布 1',
        'logical-right',
        t('Q1 OKR', [
          t('O1：提升产品体验', [
            t('KR1：核心路径耗时 -30%', [], { task: { progress: 50 } }),
            t('KR2：NPS 提升到 45', [], { task: { progress: 20 } }),
            t('行动项', [t('性能专项', [], { task: { assignee: '我' } }), t('用户访谈 5 场')]),
          ]),
          t('O2：规模化交付', [
            t('KR1：交付周期缩短到 2 周', [], { task: { progress: 35 } }),
            t('KR2：自动化用例覆盖 60%', [], { task: { progress: 15 } }),
          ]),
        ]),
      ),
  },
  {
    id: 'meeting',
    name: '会议纪要',
    desc: '结论 / 待办 / 责任人与时间',
    icon: '🗒️',
    accent: '#0d9488',
    structure: 'logical-right',
    build: () =>
      docOf(
        '画布 1',
        'logical-right',
        t('会议主题（2026-01-08）', [
          t('参会人', [t('主持人')]),
          t('议题', [t('议题 1'), t('议题 2')]),
          t('结论', [t('结论 1', [], { note: '补充背景与依据' }), t('结论 2')]),
          t('待办事项', [
            t('明确排期并同步邮件', [], { task: { assignee: '张三', due: '2026-01-09' } }),
            t('输出接口文档', [], { task: { assignee: '李四', due: '2026-01-10' } }),
          ]),
          t('下次会议', [t('时间 / 议题')]),
        ]),
      ),
  },
  {
    id: 'todo',
    name: '待办清单',
    desc: '按优先级整理今天与本周要做的事',
    icon: '✅',
    accent: '#dc2626',
    structure: 'logical-right',
    build: () =>
      docOf(
        '画布 1',
        'logical-right',
        t('待办清单', [
          t('🔴 今天必须完成', [
            t('处理最紧急的一件事', [], { task: { progress: 0, assignee: '我' } }),
            t('回复重要消息 / 邮件', [], { task: { progress: 50, assignee: '我' } }),
          ]),
          t('🟡 本周待办', [
            t('推进核心项目', [], { task: { progress: 40, assignee: '我' } }),
            t('整理资料与文档', [], { task: { progress: 20 } }),
          ]),
          t('🟢 已完成', [
            t('确认今日日程', [], { task: { done: true } }),
            t('清理收件箱', [], { task: { done: true } }),
          ]),
          t('📦 稍后处理', [t('有空再研究的事项'), t('不紧急但重要的事')]),
        ]),
      ),
  },
  {
    id: 'study',
    name: '学习计划',
    desc: '目标 / 资料 / 节奏 / 输出检验',
    icon: '🎓',
    accent: '#4f46e5',
    structure: 'mindmap',
    build: () =>
      docOf(
        '画布 1',
        'mindmap',
        t('学习计划：主题', [
          t('🎯 学习目标', [t('学完能解决什么问题'), t('达到什么水平算学会')]),
          t('📚 学习资料', [t('课程 / 书 / 文档'), t('实践项目与案例')]),
          t('🗓️ 学习节奏', [
            t('每天 30 分钟', [], { task: { progress: 0, assignee: '我' } }),
            t('每周完成一个章节', [], { task: { progress: 0 } }),
          ]),
          t('✍️ 输出与检验', [
            t('做一个小项目', [], { task: { progress: 0 } }),
            t('写一篇学习总结', [], { note: '用自己的话复述，暴露没懂的地方' }),
          ]),
          t('🔁 复盘调整', [t('每周日回顾进度'), t('根据效果调整计划')]),
        ]),
      ),
  },
  {
    id: 'review',
    name: '复盘总结',
    desc: '目标回顾 / 实际结果 / 原因 / 下一步',
    icon: '🔍',
    accent: '#be123c',
    structure: 'logical-right',
    build: () =>
      docOf(
        '画布 1',
        'logical-right',
        t('复盘：项目或本周', [
          t('🎯 目标回顾', [t('原本预期结果'), t('关键目标与约束')]),
          t('📊 实际结果', [t('完成情况'), t('关键数据与反馈')]),
          t('🔎 原因分析', [
            t('做得好的地方', [], { note: '哪些做法值得继续保持？' }),
            t('需要改进的地方', [], { note: '问题根因是什么？' }),
          ]),
          t('💡 经验沉淀', [t('可复用的方法'), t('下次要避开的坑')]),
          t('🚀 下一步行动', [
            t('明确一个下周要做的改进', [], { task: { progress: 0, assignee: '我' } }),
          ]),
        ]),
      ),
  },
  {
    id: 'swot',
    name: 'SWOT 分析',
    desc: '优势 / 劣势 / 机会 / 威胁与策略',
    icon: '⚖️',
    accent: '#0369a1',
    structure: 'logical-right',
    build: () =>
      docOf(
        '画布 1',
        'logical-right',
        t('SWOT 分析：项目或业务', [
          t('S 优势', [t('核心资源与能力'), t('差异化亮点')]),
          t('W 劣势', [t('现有短板'), t('待补齐的能力')]),
          t('O 机会', [t('市场与用户变化'), t('可借力的渠道 / 伙伴')]),
          t('T 威胁', [t('竞争与替代方案'), t('外部风险')]),
          t('策略组合', [
            t('SO 增长策略'),
            t('WO 改善策略'),
            t('ST 防御策略'),
            t('WT 规避策略'),
          ]),
        ]),
      ),
  },
  {
    id: 'product',
    name: '需求分析',
    desc: '背景 / 用户 / 方案 / 指标 / 风险',
    icon: '📋',
    accent: '#0f766e',
    structure: 'logical-right',
    build: () =>
      docOf(
        '画布 1',
        'logical-right',
        t('需求分析：功能名称', [
          t('业务背景', [t('为什么要做'), t('现状问题与痛点')]),
          t('目标用户', [t('核心用户'), t('典型使用场景')]),
          t('需求与方案', [
            t('核心功能'),
            t('边界与暂不做'),
            t('关键交互流程', [], { note: '补充流程图或原型链接' }),
          ]),
          t('衡量指标', [t('北极星指标'), t('过程指标与埋点')]),
          t('风险与依赖', [t('技术风险'), t('跨团队依赖')]),
          t('排期与验收', [
            t('上线时间与里程碑'),
            t('验收标准', [], { task: { progress: 0, assignee: '我' } }),
          ]),
        ]),
      ),
  },
  {
    id: 'speech',
    name: '演讲提纲',
    desc: '开场 / 观点 / 案例 / 结尾与问答',
    icon: '🎤',
    accent: '#9333ea',
    structure: 'mindmap',
    build: () =>
      docOf(
        '画布 1',
        'mindmap',
        t('演讲主题', [
          t('开场', [t('用一个问题或故事抓住注意力'), t('一句话亮出核心结论')]),
          t('核心观点', [
            t('观点 1', [t('案例 / 数据支撑')]),
            t('观点 2', [t('案例 / 对比')]),
            t('观点 3', [t('可执行建议')]),
          ]),
          t('结构与节奏', [t('第一部分：提出问题'), t('第二部分：给出方案'), t('结尾：总结与号召')]),
          t('互动与问答', [t('预设问题 1'), t('预设问题 2')]),
          t('时间分配', [t('开场 2 分钟'), t('主体 10 分钟'), t('结尾与问答 3 分钟')]),
        ]),
      ),
  },
  {
    id: 'travel',
    name: '旅行计划',
    desc: '行程 / 交通住宿 / 预算 / 行前清单',
    icon: '🧳',
    accent: '#d97706',
    structure: 'logical-right',
    build: () =>
      docOf(
        '画布 1',
        'logical-right',
        t('旅行计划：目的地', [
          t('行程概览', [t('天数与日期'), t('同行人'), t('旅行主题')]),
          t('每日行程', [
            t('Day 1', [t('上午'), t('下午'), t('晚上')]),
            t('Day 2', [t('上午'), t('下午'), t('晚上')]),
            t('Day 3', [t('上午'), t('下午'), t('返回')]),
          ]),
          t('交通与住宿', [t('往返交通'), t('酒店 / 民宿'), t('当地交通')]),
          t('预算清单', [t('交通'), t('住宿'), t('餐饮'), t('门票与体验')]),
          t('行前清单', [t('证件与预订确认'), t('衣物与药品'), t('电子设备与充电器')]),
        ]),
      ),
  },
  {
    id: 'year',
    name: '年度计划',
    desc: '工作 / 学习 / 健康 / 生活 / 财务',
    icon: '🌱',
    accent: '#16a34a',
    structure: 'mindmap',
    build: () =>
      docOf(
        '画布 1',
        'mindmap',
        t('我的年度计划', [
          t('🎯 年度关键词', [t('用一个词总结今年想做到的状态')]),
          t('💼 工作与成长', [
            t('核心工作目标', [], { task: { progress: 0, assignee: '我' } }),
            t('技能提升'),
            t('作品与输出'),
          ]),
          t('📚 学习', [t('读完几本书'), t('学完一门课程')]),
          t('🏃 健康', [t('每周运动 3 次'), t('规律作息'), t('定期体检')]),
          t('❤️ 生活与关系', [t('陪伴家人'), t('安排一次旅行'), t('培养一个爱好')]),
          t('💰 财务', [t('储蓄目标'), t('消费规划')]),
        ]),
      ),
  },
]

export function findTemplate(id: string): TemplateDef | undefined {
  return TEMPLATES.find((x) => x.id === id)
}

export function buildDocFromTemplate(id: string): MapDoc {
  const tpl = findTemplate(id) || TEMPLATES[0]
  return tpl.build()
}
