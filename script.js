// ══════════════════════════════════════════════════════════
//  MiniOS Simulator — script.js
//  Organização:
//    1. Estado global       (State)
//    2. Módulo de Memória   (Memory)
//    3. Módulo de Log       (Log)
//    4. Módulo de Renderização (Renderer)
//    5. Módulo de Processos (ProcessManager)
//    6. Escalonador         (Scheduler)
//    7. Clock               (Clock)
//    8. Funções globais (ponte HTML → módulos)
//    9. Inicialização
// ══════════════════════════════════════════════════════════


// ──────────────────────────────────────────────────────────
//  1. ESTADO GLOBAL
//  Objeto único que guarda tudo que o simulador precisa
// ──────────────────────────────────────────────────────────
const State = {
  pidCounter:    1,      // Próximo PID a ser atribuído
  tickCount:     0,      // Tick atual do clock
  quantumUsed:   0,      // Ticks que o processo atual já usou
  clockRunning:  false,  // Clock automático ligado?
  clockInterval: null,   // Referência ao setInterval
  clockSpeed:    700,    // Velocidade do clock (ms/tick)

  readyQueue:    [],     // Processos prontos para executar
  blockedQueue:  [],     // Processos bloqueados esperando I/O
  doneList:      [],     // Processos finalizados
  runningProc:   null,   // Processo em execução (ou null)
};

// Paleta de cores — cada processo recebe uma cor única
const PROC_COLORS = [
  '#3b82f6', '#a855f7', '#22c55e', '#ef4444',
  '#f97316', '#06b6d4', '#ec4899', '#84cc16',
];
let colorIdx = 0;


// ──────────────────────────────────────────────────────────
//  2. MÓDULO DE MEMÓRIA
//  Gerencia alocação e liberação de blocos de memória
// ──────────────────────────────────────────────────────────
const Memory = (() => {
  const TOTAL_BLOCKS = 16;
  const _map = new Array(TOTAL_BLOCKS).fill(null); // null=livre, pid=ocupado

  // Quantos blocos estão livres
  function freeCount() {
    return _map.filter(b => b === null).length;
  }

  // Aloca N blocos para um processo, salvando os índices no PCB
  function allocate(pcb, amount) {
    let count = 0;
    for (let i = 0; i < TOTAL_BLOCKS && count < amount; i++) {
      if (_map[i] === null) {
        _map[i] = pcb.pid;
        pcb.memAddrs.push(i);
        count++;
      }
    }
  }

  // Libera todos os blocos de um processo
  function free(pcb) {
    pcb.memAddrs.forEach(i => { _map[i] = null; });
    pcb.memAddrs = [];
  }

  // Retorna cópia do mapa para leitura externa
  function getMap() { return [..._map]; }

  // Limpa o mapa inteiro (usado no reset)
  function clear() { _map.fill(null); }

  return { TOTAL_BLOCKS, freeCount, allocate, free, getMap, clear };
})();


// ──────────────────────────────────────────────────────────
//  3. MÓDULO DE LOG
//  Registra eventos no painel de log da interface
// ──────────────────────────────────────────────────────────
const Log = (() => {
  const MAX_ENTRIES = 80;

  function write(msg, type = 'info') {
    const panel = document.getElementById('log-panel');
    const entry = document.createElement('div');
    entry.className = `log-entry ${type}`;
    entry.innerHTML =
      `<span class="log-time">T=${State.tickCount}</span>` +
      `<span class="log-msg">${msg}</span>`;
    panel.appendChild(entry);
    panel.scrollTop = panel.scrollHeight;
    while (panel.children.length > MAX_ENTRIES) {
      panel.removeChild(panel.firstChild);
    }
  }

  function clear() {
    document.getElementById('log-panel').innerHTML = '';
  }

  return { write, clear };
})();


// ──────────────────────────────────────────────────────────
//  4. MÓDULO DE RENDERIZAÇÃO
//  Atualiza a interface com base no estado atual
// ──────────────────────────────────────────────────────────
const Renderer = (() => {

  // Ponto de entrada — atualiza tudo
  function render() {
    const quantum = _getQuantum();
    _renderHeader(quantum);
    _renderCPU();
    _renderQueue('ready-queue',   State.readyQueue,   'ready-count');
    _renderQueue('blocked-queue', State.blockedQueue, 'blocked-count');
    _renderDone();
    _renderMemory();
  }

  function _getQuantum() {
    return parseInt(document.getElementById('in-quantum').value) || 4;
  }

  // Header: tick, cpu, memória usada, barra de quantum
  function _renderHeader(quantum) {
    const used = Memory.getMap().filter(b => b !== null).length;
    document.getElementById('hdr-tick').textContent = State.tickCount;
    document.getElementById('hdr-cpu').textContent  = State.runningProc?.name ?? 'IDLE';
    document.getElementById('hdr-mem').textContent  = `${used}/${Memory.TOTAL_BLOCKS}`;

    const pct = State.runningProc
      ? Math.min(100, (State.quantumUsed / quantum) * 100) : 0;
    document.getElementById('quantum-fill').style.width  = pct + '%';
    document.getElementById('quantum-label').textContent = State.runningProc
      ? `${State.quantumUsed} / ${quantum}` : `0 / ${quantum}`;
  }

  // Box da CPU central
  function _renderCPU() {
    document.getElementById('cpu-process').innerHTML = State.runningProc
      ? _buildCard(State.runningProc, true)
      : '<span class="cpu-idle">— idle —</span>';
  }

  // Qualquer fila (prontos ou bloqueados)
  function _renderQueue(elId, queue, countId) {
    document.getElementById(countId).textContent = queue.length;
    document.getElementById(elId).innerHTML = queue.length === 0
      ? '<div class="empty-state">vazia</div>'
      : queue.map(p => _buildCard(p)).join('');
  }

  // Lista de finalizados (mostra só os 5 mais recentes)
  function _renderDone() {
    document.getElementById('done-count').textContent = State.doneList.length;
    document.getElementById('done-queue').innerHTML = State.doneList.length === 0
      ? '<div class="empty-state">nenhum</div>'
      : State.doneList.slice(0, 5).map(p => `
          <div class="proc-card" style="opacity:.6;border-color:var(--border);">
            <div class="proc-top">
              <span class="proc-name" style="color:var(--muted)">${p.name}</span>
              <span class="proc-pid">PID ${p.pid}</span>
            </div>
            <span style="font-family:var(--mono);font-size:10px;color:var(--muted);">
              finalizado · burst=${p.burstTotal}
            </span>
          </div>`).join('');
  }

  // Mapa de memória e legenda
  function _renderMemory() {
    const memMap   = Memory.getMap();
    const allProcs = [
      ...(State.runningProc ? [State.runningProc] : []),
      ...State.readyQueue,
      ...State.blockedQueue,
    ];
    const pidColor = Object.fromEntries(allProcs.map(p => [p.pid, p.color]));

    document.getElementById('mem-count').textContent =
      `${memMap.filter(b => b !== null).length}/${Memory.TOTAL_BLOCKS}`;

    document.getElementById('mem-grid').innerHTML = memMap.map((pid, i) => {
      if (pid === null)
        return `<div class="mem-block free" title="Bloco ${i} — livre">${i}</div>`;
      const c     = pidColor[pid] || '#555';
      const proc  = allProcs.find(p => p.pid === pid);
      const label = proc ? proc.name.substring(0, 3) : `P${pid}`;
      return `<div class="mem-block used"
        title="Bloco ${i} — ${proc?.name ?? 'PID ' + pid}"
        style="background:${c}22;border-color:${c}66;color:${c};">${label}</div>`;
    }).join('');

    const seen = new Set();
    document.getElementById('mem-legend').innerHTML = allProcs
      .filter(p => !seen.has(p.pid) && seen.add(p.pid))
      .map(p => `<div class="mem-legend-item">
        <div class="mem-dot" style="background:${p.color};"></div>${p.name}
      </div>`).join('');
  }

  // Constrói o HTML de um card de processo
  function _buildCard(p, inCPU = false) {
    const prioBadge = {
      high:   '<span class="proc-badge badge-prio-high">ALTA</span>',
      medium: '<span class="proc-badge badge-prio-medium">MED</span>',
      low:    '<span class="proc-badge badge-prio-low">BAIXA</span>',
    }[p.priority];

    const burstPct = Math.max(0, (p.burstLeft / p.burstTotal) * 100);

    const ioLabel = p.state === 'blocked'
      ? `<span style="font-family:var(--mono);font-size:10px;color:var(--yellow);">
           I/O: ${p.ioTimer} tick(s)</span>` : '';

    const btnIO   = (p.state !== 'blocked')
      ? `<button class="btn-sm io" onclick="ProcessManager.sendToIO(${p.pid})">→ I/O</button>` : '';
    const btnPrio = `<button class="btn-sm" onclick="ProcessManager.changePriority(${p.pid})">↕ prio</button>`;
    const btnKill = `<button class="btn-sm danger" onclick="ProcessManager.kill(${p.pid})">✕ kill</button>`;

    return `
      <div class="proc-card ${inCPU ? 'running' : p.state === 'blocked' ? 'blocked' : ''}"
           style="border-left:3px solid ${p.color};">
        <div class="proc-top">
          <span class="proc-name">${p.name}</span>
          <span class="proc-pid">PID ${p.pid}</span>
        </div>
        <div class="proc-meta">
          ${prioBadge}
          <span class="proc-burst">burst: ${p.burstLeft}/${p.burstTotal}</span>
          <span style="font-family:var(--mono);font-size:10px;color:var(--muted);">mem: ${p.memBlocks}</span>
          ${ioLabel}
        </div>
        <div class="burst-bar">
          <div class="burst-fill" style="width:${burstPct}%;background:${p.color};opacity:.8;"></div>
        </div>
        <div class="proc-actions">${btnIO}${btnPrio}${btnKill}</div>
      </div>`;
  }

  return { render };
})();


// ──────────────────────────────────────────────────────────
//  5. MÓDULO DE PROCESSOS
//  Criação, remoção e alteração de processos (PCB)
// ──────────────────────────────────────────────────────────
const ProcessManager = (() => {

  function _nextColor() {
    return PROC_COLORS[colorIdx++ % PROC_COLORS.length];
  }

  // Busca um processo em todas as filas pelo PID
  function _findByPid(pid) {
    return [State.runningProc, ...State.readyQueue, ...State.blockedQueue]
      .find(p => p?.pid === pid) ?? null;
  }

  // Remove um processo de uma fila e libera sua memória
  function _removeFromQueue(queue, pid) {
    const idx = queue.findIndex(p => p.pid === pid);
    if (idx !== -1) {
      Memory.free(queue[idx]);
      queue.splice(idx, 1);
    }
  }

  // Cria um novo PCB e coloca na fila de prontos
  function create({ name, burst, priority, mem }) {
    if (mem > Memory.freeCount()) {
      Log.write(`Sem memória para ${name} (precisa ${mem}, livre ${Memory.freeCount()})`, 'error');
      return;
    }

    const pcb = {
      pid:        State.pidCounter++,
      name:       name || `proc_${State.pidCounter}`,
      state:      'ready',
      priority,
      burstTotal: burst,
      burstLeft:  burst,
      memBlocks:  mem,
      memAddrs:   [],
      ioTimer:    0,
      createdAt:  State.tickCount,
      color:      _nextColor(),
    };

    Memory.allocate(pcb, mem);
    State.readyQueue.push(pcb);
    Log.write(`[${pcb.name}] PID=${pcb.pid} criado → READY (burst=${burst}, mem=${mem})`, 'success');
    Renderer.render();
  }

  // Encerra um processo (SIGKILL)
  function kill(pid) {
    _removeFromQueue(State.readyQueue, pid);
    _removeFromQueue(State.blockedQueue, pid);

    if (State.runningProc?.pid === pid) {
      Memory.free(State.runningProc);
      State.runningProc = null;
      State.quantumUsed = 0;
    }

    Log.write(`PID=${pid} encerrado (SIGKILL)`, 'warn');
    Renderer.render();
  }

  // Cicla a prioridade: low → medium → high → low
  function changePriority(pid) {
    const order = ['low', 'medium', 'high'];
    const proc  = _findByPid(pid);
    if (!proc) return;
    proc.priority = order[(order.indexOf(proc.priority) + 1) % order.length];
    Log.write(`[${proc.name}] prioridade → ${proc.priority.toUpperCase()}`, 'info');
    Renderer.render();
  }

  // Bloqueia um processo para I/O (4 ticks)
  function sendToIO(pid) {
    const isRunning = State.runningProc?.pid === pid;
    const proc = isRunning
      ? State.runningProc
      : State.readyQueue.find(p => p.pid === pid);

    if (!proc) return;

    if (isRunning) {
      State.runningProc = null;
      State.quantumUsed = 0;
    } else {
      State.readyQueue.splice(State.readyQueue.indexOf(proc), 1);
    }

    proc.state   = 'blocked';
    proc.ioTimer = 4;
    State.blockedQueue.push(proc);
    Log.write(`[${proc.name}] → I/O (${proc.ioTimer} ticks)`, 'warn');
    Renderer.render();
  }

  return { create, kill, changePriority, sendToIO };
})();


// ──────────────────────────────────────────────────────────
//  6. MÓDULO DO ESCALONADOR — ROUND-ROBIN
//  Decide qual processo usa a CPU a cada tick
// ──────────────────────────────────────────────────────────
const Scheduler = (() => {

  // Avança o simulador 1 tick
  function step() {
    const quantum = parseInt(document.getElementById('in-quantum').value) || 4;
    State.tickCount++;

    _tickIO();
    _dispatch();
    _execute(quantum);

    Renderer.render();
  }

  // Decrementa timers de I/O e retorna processos prontos à fila
  function _tickIO() {
    for (let i = State.blockedQueue.length - 1; i >= 0; i--) {
      State.blockedQueue[i].ioTimer--;
      if (State.blockedQueue[i].ioTimer <= 0) {
        const proc = State.blockedQueue.splice(i, 1)[0];
        proc.state = 'ready';
        State.readyQueue.push(proc);
        Log.write(`[${proc.name}] I/O concluído → READY`, 'info');
      }
    }
  }

  // Coloca o próximo processo na CPU se ela estiver livre
  function _dispatch() {
    if (State.runningProc) return;
    if (State.readyQueue.length === 0) {
      Log.write(`Tick ${State.tickCount}: CPU idle`, 'info');
      return;
    }
    State.runningProc       = State.readyQueue.shift();
    State.runningProc.state = 'running';
    State.quantumUsed       = 0;
    Log.write(`[${State.runningProc.name}] PID=${State.runningProc.pid} → RUNNING`, 'success');
  }

  // Executa 1 tick: verifica fim de burst ou preempção por quantum
  function _execute(quantum) {
    if (!State.runningProc) return;
    State.runningProc.burstLeft--;
    State.quantumUsed++;

    if (State.runningProc.burstLeft <= 0) {
      _finalize();
    } else if (State.quantumUsed >= quantum) {
      _preempt();
    }
  }

  // Finaliza o processo atual
  function _finalize() {
    State.runningProc.state = 'done';
    Memory.free(State.runningProc);
    State.doneList.unshift(State.runningProc);
    Log.write(`[${State.runningProc.name}] finalizado em tick ${State.tickCount}`, 'success');
    State.runningProc = null;
    State.quantumUsed = 0;
  }

  // Preempção: processo volta para o final da fila
  function _preempt() {
    State.runningProc.state = 'ready';
    Log.write(`[${State.runningProc.name}] quantum esgotado → preempção`, 'warn');
    State.readyQueue.push(State.runningProc);
    State.runningProc = null;
    State.quantumUsed = 0;
  }

  return { step };
})();


// ──────────────────────────────────────────────────────────
//  7. MÓDULO DO CLOCK
//  Controla tempo automático e reset do simulador
// ──────────────────────────────────────────────────────────
const Clock = (() => {

  // Liga/desliga o clock automático
  function toggle() {
    State.clockRunning = !State.clockRunning;
    const btn = document.getElementById('btn-play');
    if (State.clockRunning) {
      btn.textContent     = '⏸ Pause';
      btn.className       = 'btn btn-red';
      State.clockInterval = setInterval(Scheduler.step, State.clockSpeed);
    } else {
      btn.textContent = '▶ Play';
      btn.className   = 'btn btn-green';
      clearInterval(State.clockInterval);
    }
  }

  // Altera a velocidade do clock em tempo real
  function setSpeed(ms) {
    State.clockSpeed = parseInt(ms);
    if (State.clockRunning) {
      clearInterval(State.clockInterval);
      State.clockInterval = setInterval(Scheduler.step, State.clockSpeed);
    }
    Log.write(`Clock → ${ms}ms/tick`, 'info');
  }

  // Reseta o simulador inteiro para o estado inicial
  function reset() {
    if (State.clockRunning) toggle();
    Object.assign(State, {
      pidCounter:   1,
      tickCount:    0,
      quantumUsed:  0,
      readyQueue:   [],
      blockedQueue: [],
      doneList:     [],
      runningProc:  null,
    });
    colorIdx = 0;
    Memory.clear();
    Log.clear();
    Log.write('Sistema reiniciado', 'info');
    Renderer.render();
  }

  return { toggle, setSpeed, reset };
})();


// ──────────────────────────────────────────────────────────
//  8. FUNÇÕES GLOBAIS
//  Pontes entre os eventos onclick do HTML e os módulos
// ──────────────────────────────────────────────────────────

function createProcess() {
  ProcessManager.create({
    name:     document.getElementById('in-name').value.trim(),
    burst:    parseInt(document.getElementById('in-burst').value) || 4,
    priority: document.getElementById('in-prio').value,
    mem:      parseInt(document.getElementById('in-mem').value) || 2,
  });
}

function toggleClock()   { Clock.toggle(); }
function stepClock()     { Scheduler.step(); }
function resetAll()      { Clock.reset(); }
function changeSpeed(ms) { Clock.setSpeed(ms); }


// ──────────────────────────────────────────────────────────
//  9. INICIALIZAÇÃO
// ──────────────────────────────────────────────────────────
Renderer.render();
Log.write('MiniOS Simulator inicializado. Crie processos e pressione Play.', 'info');
