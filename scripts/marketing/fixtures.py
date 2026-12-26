"""Fictional, deterministic marketing data. Never read a real browser profile."""

LOCALES = ("zh-CN", "zh-TW", "en")


def sample(locale):
    def label(zh, tw, en):
        return (zh, tw, en)[LOCALES.index(locale)]

    spaces = [
        dict(id="work", name=label("工作", "工作", "Work"), color="#6c43dd"),
        dict(id="home", name=label("家庭", "家庭", "Home"), color="#21826f"),
        dict(id="design", name=label("设计灵感", "設計靈感", "Design"), color="#bf4081"),
        dict(id="learn", name=label("学习计划", "學習計畫", "Learning"), color="#1979c6"),
        dict(id="trip", name=label("旅行清单", "旅行清單", "Travel"), color="#c64f23"),
        dict(id="public", name=label("公共空间", "共用空間", "Shared")),
    ]
    nodes = []

    def add(key, title, host="", path="", parent=None, space="work"):
        nodes.append(dict(id=key, title=title, spaceId=space, parentId=parent,
                          type="bookmark" if host else "folder", sort=(len(nodes)+1)*1024,
                          url=f"https://{host}.example/{path}" if host else "", deletedAt=None))

    add("calendar", label("我的日历", "我的行事曆", "Calendar"), "calendar", space="public")
    add("mail", label("邮件收件箱", "電子郵件", "Mail"), "mail", space="public")
    add("notes", label("随手记", "隨手筆記", "Quick notes"), "notes", space="public")
    add("project", label("项目协作", "專案協作", "Projects"))
    add("board", label("迭代看板", "開發看板", "Sprint board"), "board", "sprint", "project")
    add("brief", label("产品路线图", "產品路線圖", "Product roadmap"), "docs", "roadmap", "project")
    add("research", label("用户研究", "使用者研究", "User research"), "research", "interviews", "project")
    add("design", label("设计资源", "設計資源", "Design assets"))
    add("colors", label("色彩系统", "色彩系統", "Color library"), "studio", "colors", "design")
    add("patterns", label("交互规范", "互動規範", "Interaction guide"), "studio", "patterns", "design")
    add("archive", label("团队知识库", "團隊知識庫", "Team handbook"), "handbook")
    add("reviews", label("会议纪要", "會議紀錄", "Meeting notes"), "minutes")
    add("metrics", label("数据看板", "資料儀表板", "Analytics"), "insights")
    add("sandbox", label("组件预览", "元件預覽", "Component lab"), "playground")
    add("research-hub", label("行业观察", "產業觀察", "Industry news"), "journal")
    add("slides", label("演示文稿", "簡報", "Presentations"), "slides")
    add("tools", label("开发工具", "開發工具", "Dev tools"))
    add("api", label("接口文档", "API 文件", "API docs"), "developer", "api", "tools")
    add("repo", label("代码仓库", "程式碼儲存庫", "Code repository"), "code", "source", "tools")
    add("build", label("构建记录", "建置紀錄", "Build history"), "builds", "history", "tools")
    add("tasks", label("本周计划", "本週計畫", "Weekly plan"), "tasks")
    add("ideas", label("灵感收集", "靈感蒐集", "Idea board"), "ideas")
    add("files", label("共享文件", "共用檔案", "Team files"), "drive")
    add("home-folder", label("家庭相册", "家庭相簿", "Family albums"), space="home")
    add("home-tools", label("生活工具", "生活工具", "Everyday tools"), space="home")
    add("home-food", label("食谱收藏", "食譜收藏", "Recipes"), "recipes", space="home")
    add("home-books", label("我的书架", "我的書架", "Bookshelf"), "books", space="home")
    add("home-movies", label("观影清单", "觀影清單", "Movie list"), "watch", space="home")
    add("home-music", label("音乐电台", "音樂電台", "Radio"), "radio", space="home")
    add("home-map", label("周末地图", "週末地圖", "Weekend map"), "maps", space="home")
    add("home-journal", label("家庭日记", "家庭日記", "Family journal"), "journal", "family", space="home")
    add("photo", label("山间日落", "山間日落", "Mountain sunset"), "albums", "sunset", "home-folder", "home")
    add("beach", label("夏日海岸", "夏日海岸", "Summer coast"), "albums", "coast", "home-folder", "home")
    add("clock", label("世界时钟", "世界時鐘", "World clock"), "clock", "", "home-tools", "home")
    add("weather", label("天气预报", "天氣預報", "Weather"), "weather", "", "home-tools", "home")
    add("collection", label("界面收藏", "介面收藏", "Inspiration"), space="design")
    add("old-color", label("配色参考", "配色參考", "Color reference"), "studio", "colors", "collection", "design")
    add("poster", label("海报画廊", "海報藝廊", "Poster gallery"), "gallery", "prints", "collection", "design")
    add("type", label("字体样本", "字型樣本", "Typeface samples"), "type", space="design")
    add("reading", label("稍后阅读", "稍後閱讀", "Read later"), space="learn")
    add("old-api", label("开发入门", "開發入門", "Getting started"), "developer", "api", "reading", "learn")
    for i, title in enumerate([
            label("摄影课", "攝影課", "Photography"), label("设计史", "設計史", "Design history"),
            label("前端笔记", "前端筆記", "Frontend notes"), label("语言练习", "語言練習", "Languages"),
            label("阅读计划", "閱讀計畫", "Reading list"), label("数据分析", "資料分析", "Data analysis")]):
        add(f"course-{i}", title, "courses", f"lesson-{i}", space="learn")
    for i, title in enumerate([
            label("徒步路线", "健行路線", "Hiking routes"), label("城市指南", "城市指南", "City guide"),
            label("火车时刻", "火車時刻", "Train schedule"), label("周末小屋", "週末小屋", "Cabins")]):
        add(f"trip-{i}", title, "travel", f"plan-{i}", space="trip")
    return spaces, nodes


def web_state(locale):
    spaces, nodes = sample(locale)
    config = dict(kind="local", lastSync=None, error=None, dirty=False, endpoint="", username="", bucket="", region="")
    return dict(ok=True, revision=1, locale=locale, syncPaused=False, spacePrefsVersion=1,
                checkLinksVersion=1, transferVersion=1, retention={"days": 0}, spaces=spaces,
                nodes=nodes, sync=[], snapshots=[], defaultSync=config)


def extension_state(locale):
    spaces, nodes = sample(locale)
    spaces = [s for s in spaces if s["id"] != "public"]
    # Four shared bookmarks and two rows of four home items on the offline page.
    nodes.append(dict(id="shared-drive",title=("Cloud drive" if locale=="en" else
                       "雲端硬碟" if locale=="zh-TW" else "云盘"),spaceId="public",parentId=None,
                       type="bookmark",url="https://cloud.example/",sort=99999,deletedAt=None))
    binding = dict(clientId="demo", scope="local", bar="bar", store="store", other="other", archive="archive",
                   active="home", spaces=[dict(s,folder="folder-"+s["id"]) for s in spaces], fixed=[],
                   links=[dict(native="browser-"+n["id"],node=n) for n in nodes])
    return dict(locale=locale, binding=binding, available=spaces, transferVersion=1,
                dashboardPublic=True, dashboardNewTab=True, lastSync=1768468200000)


def manager_state(locale):
    spaces, nodes = sample(locale)
    items = [dict(n,selectable=True) for n in nodes]
    return dict(kind="manager",active="work",stamp="demo",spaces=spaces,items=items)
