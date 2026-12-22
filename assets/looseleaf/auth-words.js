(() => {
  const words = {
    app: ["NotePair","NotePair"],
    bearName: ["有熊","YouBear"],
    hint: ["登录后回到手账","Sign in to open your journal"],
    login: ["登录","Sign in"],
    register: ["注册","Sign up"],
    create: ["注册并进入","Create account"],
    username: ["名字","Name"],
    password: ["密码","Password"],
    loginFailed: ["没登录上","Couldn’t sign in."],
    offline: ["连不上服务","Couldn’t reach the host."],
    signedIn: ["已登录 {name}，可以回到手账。","Signed in as {name}. You can return to your journal."],
    logout: ["退出登录","Sign out"],
    first: ["第一次来，先给自己起个名字","Choose a name for your journal account."],
    drag: ["拖动信纸","Move window"],
    controls: ["信纸窗口","Window controls"],
    minimize: ["最小化","Minimize"],
    hide: ["收起信纸","Hide"],
    empty: ["名字不能为空","Enter a name."],
    long: ["名字最多 24 个字","Use up to 24 characters for your name."],
    invalid: ["名字里有不能用的字符","Your name contains unsupported characters."],
    short: ["密码至少 4 位","Use at least 4 characters for your password."],
    length: ["密码太长","Your password is too long."],
    taken: ["这个名字已经有人用了","That name is taken."],
    wrong: ["名字或密码不对","Incorrect name or password."],
    connectTitle: ["NotePair · 连接自己的主机","NotePair · Connect to host"],
    where: ["你的手账放在哪儿？","Where is your journal?"],
    hostHint: ["先打开自己的主机，把窗口里的地址抄到这里。同一台电脑用下面的地址就好。","Start your host and enter the address it shows. On this computer, use the address below."],
    address: ["主机地址","Host address"],
    connect: ["连接手账","Connect"],
    connecting: ["去找找这台主机…","Connecting…"],
    failed: ["没连上，再试一次。","Couldn’t connect. Try again."],
    url: ["填入完整的主机地址，不带路径、账号或密码。","Enter the full host address without a path, username or password."],
    noHost: ["没连上这台主机。看看地址和端口，确认主机已经启动。","Check the address and port, and make sure your host is running."],
    noSave: ["没存下地址，检查一下文件夹权限。","Couldn’t save the address. Check folder permissions."],
  };
  NotePair.add('auth', words);
  // 老主机只返回中文错误描述。只匹配已知的固定错误，不处理用户输入。
  const errors = ['empty','long','invalid','short','length','taken','wrong','url','noHost','noSave'];
  NotePair.authError = (message, fallback) => NotePair.t('auth.' + (errors.find(k => words[k][0] === message) || fallback));
})();
