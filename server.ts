// Multiplayer Bingo Game Server for Assefa Digital Bingo
// 100% Deno Compatible - Deployable on Deno Deploy

// Import Deno standard library
import { serve } from "https://deno.land/std@0.200.0/http/server.ts";
import { encodeBase64 } from "https://deno.land/std@0.200.0/encoding/base64.ts";

// Types
interface Player {
  id: string;
  name: string;
  phone: string;
  stake: number;
  boardId: number;
  gameType: string;
  ws: WebSocket;
  isAdmin: boolean;
  markedNumbers: Set<number>;
  connected: boolean;
  joinedAt: Date;
  lastPing: Date;
}

interface GameSession {
  id: string;
  type: string;
  calledNumbers: number[];
  players: Map<string, Player>;
  gameActive: boolean;
  autoCall: boolean;
  lastCall: Date | null;
  createdAt: Date;
  adminPassword: string;
}

interface WebSocketMessage {
  type: string;
  [key: string]: any;
}

// Game State
const gameSessions = new Map<string, GameSession>();
const activeGames = new Map<string, GameSession>();
const ADMIN_PASSWORD = "asse2123";

// Heartbeat interval (30 seconds)
const HEARTBEAT_INTERVAL = 30000;
const CONNECTION_TIMEOUT = 60000;

// Create a new game session
function createGameSession(type: string = '75ball'): GameSession {
  const sessionId = `game_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
  
  const session: GameSession = {
    id: sessionId,
    type,
    calledNumbers: [],
    players: new Map(),
    gameActive: false,
    autoCall: true,
    lastCall: null,
    createdAt: new Date(),
    adminPassword: ADMIN_PASSWORD
  };
  
  gameSessions.set(sessionId, session);
  activeGames.set(sessionId, session);
  
  console.log(`Created new game session: ${sessionId} (${type})`);
  
  return session;
}

// Get or create active session
function getOrCreateSession(): GameSession {
  if (activeGames.size > 0) {
    // Return the most recent active session
    return Array.from(activeGames.values())[0];
  }
  
  return createGameSession();
}

// Get session by ID
function getSession(sessionId: string): GameSession | undefined {
  return gameSessions.get(sessionId);
}

// Broadcast message to all players in a session
function broadcastToSession(
  session: GameSession, 
  message: WebSocketMessage, 
  excludePlayerId?: string
): void {
  const data = JSON.stringify(message);
  
  for (const [playerId, player] of session.players.entries()) {
    if (player.connected && player.ws.readyState === WebSocket.OPEN && playerId !== excludePlayerId) {
      try {
        player.ws.send(data);
      } catch (error) {
        console.error(`Error broadcasting to player ${playerId}:`, error);
        player.connected = false;
      }
    }
  }
}

// Send message to specific player
function sendToPlayer(player: Player, message: WebSocketMessage): void {
  if (player.connected && player.ws.readyState === WebSocket.OPEN) {
    try {
      player.ws.send(JSON.stringify(message));
    } catch (error) {
      console.error(`Error sending to player ${player.id}:`, error);
      player.connected = false;
    }
  }
}

// Clean up disconnected players
function cleanupDisconnectedPlayers(session: GameSession): void {
  const now = new Date();
  
  for (const [playerId, player] of session.players.entries()) {
    if (!player.connected || (now.getTime() - player.lastPing.getTime() > CONNECTION_TIMEOUT)) {
      console.log(`Removing disconnected player: ${playerId}`);
      
      // Notify other players
      broadcastToSession(session, {
        type: 'playerLeft',
        playerId: playerId,
        playerName: player.name,
        reason: 'disconnected'
      }, playerId);
      
      // Close WebSocket if still open
      if (player.ws.readyState === WebSocket.OPEN) {
        try {
          player.ws.close(1000, "Connection timeout");
        } catch (error) {
          // Ignore errors
        }
      }
      
      session.players.delete(playerId);
    }
  }
}

// Generate random number for game type
function generateRandomNumber(gameType: string, calledNumbers: number[]): number {
  let range: number;
  
  switch (gameType) {
    case '75ball':
    case 'pattern':
      range = 75;
      break;
    case '90ball':
    case 'coverall':
      range = 90;
      break;
    case '30ball':
      range = 30;
      break;
    case '50ball':
      range = 50;
      break;
    default:
      range = 75;
  }
  
  let newNumber: number;
  do {
    newNumber = Math.floor(Math.random() * range) + 1;
  } while (calledNumbers.includes(newNumber));
  
  return newNumber;
}

// Format number display for game type
function formatNumberDisplay(number: number, gameType: string): string {
  if (['75ball', '50ball', 'pattern'].includes(gameType)) {
    const letters = 'BINGO';
    const columnSize = gameType === '50ball' ? 10 : 15;
    const columnIndex = Math.min(Math.floor((number - 1) / columnSize), 4);
    return `${letters[columnIndex]}-${number}`;
  }
  return number.toString();
}

// Calculate win amount
function calculateWinAmount(session: GameSession, playerStake: number): number {
  const connectedPlayers = Array.from(session.players.values()).filter(p => p.connected);
  const totalStakes = connectedPlayers.reduce((sum, p) => sum + p.stake, 0);
  
  // 80% of total stakes * 97% (3% service fee)
  const winAmount = Math.floor(0.8 * totalStakes * 0.97);
  return winAmount;
}

// Handle WebSocket connection
async function handleWebSocketConnection(req: Request): Promise<Response> {
  const { socket, response } = Deno.upgradeWebSocket(req);
  let currentPlayer: Player | null = null;
  let currentSession: GameSession | null = null;
  
  // WebSocket event handlers
  socket.onopen = () => {
    console.log('New WebSocket connection established');
    
    // Send welcome message
    socket.send(JSON.stringify({
      type: 'connected',
      message: 'Connected to Assefa Digital Bingo Server',
      timestamp: new Date().toISOString(),
      serverVersion: '1.0.0'
    }));
  };
  
  socket.onmessage = (event) => {
    try {
      const message = JSON.parse(event.data) as WebSocketMessage;
      handleWebSocketMessage(message, socket, currentPlayer, currentSession);
    } catch (error) {
      console.error('Error parsing WebSocket message:', error);
      socket.send(JSON.stringify({
        type: 'error',
        message: 'Invalid message format'
      }));
    }
  };
  
  socket.onclose = () => {
    console.log(`WebSocket connection closed for player: ${currentPlayer?.id || 'unknown'}`);
    
    if (currentPlayer && currentSession) {
      currentPlayer.connected = false;
      currentPlayer.lastPing = new Date();
      
      // Notify other players
      broadcastToSession(currentSession, {
        type: 'playerLeft',
        playerId: currentPlayer.id,
        playerName: currentPlayer.name,
        reason: 'disconnected'
      }, currentPlayer.id);
    }
  };
  
  socket.onerror = (error) => {
    console.error('WebSocket error:', error);
  };
  
  // Handle incoming WebSocket messages
  async function handleWebSocketMessage(
    message: WebSocketMessage,
    ws: WebSocket,
    player: Player | null,
    session: GameSession | null
  ) {
    try {
      switch (message.type) {
        case 'ping':
          // Heartbeat response
          if (player) {
            player.lastPing = new Date();
          }
          ws.send(JSON.stringify({ type: 'pong', timestamp: Date.now() }));
          break;
          
        case 'connect':
          // New connection with session ID
          const sessionId = message.sessionId || 'default';
          currentSession = getSession(sessionId) || getOrCreateSession();
          
          ws.send(JSON.stringify({
            type: 'connected',
            sessionId: currentSession.id,
            gameType: currentSession.type,
            gameActive: currentSession.gameActive,
            calledNumbers: currentSession.calledNumbers,
            totalPlayers: currentSession.players.size,
            message: 'Welcome to Assefa Digital Bingo!'
          }));
          break;
          
        case 'register':
          // Register new player
          currentSession = getSession(message.sessionId) || getOrCreateSession();
          
          // Check if player already exists
          const existingPlayer = Array.from(currentSession.players.values())
            .find(p => p.phone === message.playerPhone);
          
          if (existingPlayer && existingPlayer.connected) {
            ws.send(JSON.stringify({
              type: 'error',
              message: 'Player with this phone already connected'
            }));
            return;
          }
          
          // Create new player
          const newPlayer: Player = {
            id: message.playerId || `player_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`,
            name: message.playerName,
            phone: message.playerPhone,
            stake: parseInt(message.stake) || 25,
            boardId: parseInt(message.boardId) || 1,
            gameType: message.gameType || '75ball',
            ws: ws,
            isAdmin: message.isAdmin || false,
            markedNumbers: new Set(),
            connected: true,
            joinedAt: new Date(),
            lastPing: new Date()
          };
          
          currentPlayer = newPlayer;
          currentSession.players.set(newPlayer.id, newPlayer);
          
          console.log(`New player registered: ${newPlayer.name} (${newPlayer.id})`);
          
          // Send current game state to new player
          sendToPlayer(newPlayer, {
            type: 'gameState',
            state: {
              sessionId: currentSession.id,
              gameType: currentSession.type,
              gameActive: currentSession.gameActive,
              calledNumbers: currentSession.calledNumbers,
              players: Array.from(currentSession.players.values())
                .filter(p => p.connected)
                .map(p => ({
                  id: p.id,
                  name: p.name,
                  stake: p.stake,
                  isAdmin: p.isAdmin
                })),
              totalPlayers: currentSession.players.size
            }
          });
          
          // Notify other players
          broadcastToSession(currentSession, {
            type: 'playerJoined',
            player: {
              id: newPlayer.id,
              name: newPlayer.name,
              phone: newPlayer.phone,
              stake: newPlayer.stake,
              boardId: newPlayer.boardId,
              gameType: newPlayer.gameType
            }
          }, newPlayer.id);
          
          break;
          
        case 'mark':
          // Player marks a number
          if (!currentPlayer || !currentSession) return;
          
          const numberToMark = parseInt(message.number);
          if (isNaN(numberToMark)) return;
          
          currentPlayer.markedNumbers.add(numberToMark);
          
          console.log(`Player ${currentPlayer.name} marked number: ${numberToMark}`);
          
          // Check for win
          checkForWin(currentSession, currentPlayer);
          
          break;
          
        case 'callNumber':
          // Player or admin calls a number
          if (!currentSession) return;
          
          // Check if player is admin for manual calls
          if (message.isManual && (!currentPlayer || !currentPlayer.isAdmin)) {
            ws.send(JSON.stringify({
              type: 'error',
              message: 'Only admin can manually call numbers'
            }));
            return;
          }
          
          const number = message.number || generateRandomNumber(currentSession.type, currentSession.calledNumbers);
          const display = message.display || formatNumberDisplay(number, currentSession.type);
          
          if (!currentSession.calledNumbers.includes(number)) {
            currentSession.calledNumbers.push(number);
            currentSession.lastCall = new Date();
            
            console.log(`Number called: ${display} (${number}) in session ${currentSession.id}`);
            
            // Broadcast to all players
            broadcastToSession(currentSession, {
              type: 'numberCalled',
              number: number,
              display: display,
              totalCalled: currentSession.calledNumbers.length,
              calledBy: currentPlayer?.name || 'System',
              timestamp: new Date().toISOString()
            });
          }
          
          break;
          
        case 'winDetected':
          // Player detects a win
          if (!currentPlayer || !currentSession) return;
          
          console.log(`Player ${currentPlayer.name} detected win with pattern: ${message.pattern}`);
          
          // Verify win with server
          const isValidWin = verifyWin(currentSession, currentPlayer, message.pattern);
          
          if (isValidWin) {
            // Notify player their win is valid
            sendToPlayer(currentPlayer, {
              type: 'winValid',
              pattern: message.pattern,
              message: 'Win pattern verified! Click center cell to claim.'
            });
          } else {
            sendToPlayer(currentPlayer, {
              type: 'error',
              message: 'Invalid win pattern. Please check your board.'
            });
          }
          
          break;
          
        case 'winClaim':
          // Player claims win
          if (!currentPlayer || !currentSession) return;
          
          console.log(`Player ${currentPlayer.name} claims win! Pattern: ${message.pattern}`);
          
          // Verify win again
          const isWinValid = verifyWin(currentSession, currentPlayer, message.pattern);
          
          if (!isWinValid) {
            sendToPlayer(currentPlayer, {
              type: 'error',
              message: 'Win claim rejected: Invalid pattern'
            });
            return;
          }
          
          // Calculate win amount
          const winAmount = calculateWinAmount(currentSession, currentPlayer.stake);
          
          // Broadcast win announcement
          broadcastToSession(currentSession, {
            type: 'winAnnouncement',
            winner: {
              playerId: currentPlayer.id,
              playerName: currentPlayer.name,
              playerPhone: currentPlayer.phone,
              pattern: message.pattern,
              winAmount: winAmount,
              stake: currentPlayer.stake,
              claimedAt: new Date().toISOString(),
              calledNumbers: currentSession.calledNumbers.length
            }
          });
          
          // Send confirmation to winner
          sendToPlayer(currentPlayer, {
            type: 'winConfirmed',
            winAmount: winAmount,
            pattern: message.pattern,
            transactionId: `win_${Date.now()}_${Math.random().toString(36).substr(2, 8)}`
          });
          
          // Reset game after delay
          setTimeout(() => {
            if (currentSession) {
              currentSession.calledNumbers = [];
              currentSession.gameActive = false;
              currentSession.players.forEach(p => p.markedNumbers.clear());
              
              broadcastToSession(currentSession, {
                type: 'gameReset',
                message: 'Game reset for next round',
                nextGameStarts: new Date(Date.now() + 10000).toISOString()
              });
            }
          }, 10000);
          
          break;
          
        case 'adminAuth':
          // Admin authentication
          if (message.password === ADMIN_PASSWORD) {
            if (currentPlayer) {
              currentPlayer.isAdmin = true;
            }
            
            ws.send(JSON.stringify({
              type: 'adminAuthenticated',
              message: 'Admin privileges granted',
              sessionId: currentSession?.id
            }));
            
            console.log(`Admin authenticated: ${currentPlayer?.name || 'Unknown'}`);
          } else {
            ws.send(JSON.stringify({
              type: 'error',
              message: 'Invalid admin password'
            }));
          }
          break;
          
        case 'adminCommand':
          // Admin game controls
          if (!currentPlayer || !currentPlayer.isAdmin || !currentSession) {
            ws.send(JSON.stringify({
              type: 'error',
              message: 'Admin privileges required'
            }));
            return;
          }
          
          handleAdminCommand(currentSession, message.command, message.data, currentPlayer);
          break;
          
        case 'getPlayers':
          // Get list of players
          if (!currentSession) return;
          
          ws.send(JSON.stringify({
            type: 'playersList',
            players: Array.from(currentSession.players.values())
              .filter(p => p.connected)
              .map(p => ({
                id: p.id,
                name: p.name,
                phone: p.phone,
                stake: p.stake,
                boardId: p.boardId,
                gameType: p.gameType,
                isAdmin: p.isAdmin,
                connected: p.connected,
                joinedAt: p.joinedAt
              })),
            total: currentSession.players.size
          }));
          break;
          
        case 'chat':
          // Chat message
          if (!currentPlayer || !currentSession) return;
          
          broadcastToSession(currentSession, {
            type: 'chatMessage',
            playerId: currentPlayer.id,
            playerName: currentPlayer.name,
            message: message.message,
            timestamp: new Date().toISOString()
          }, currentPlayer.id);
          break;
          
        default:
          console.log('Unknown message type:', message.type);
          ws.send(JSON.stringify({
            type: 'error',
            message: `Unknown message type: ${message.type}`
          }));
      }
    } catch (error) {
      console.error('Error handling WebSocket message:', error);
      ws.send(JSON.stringify({
        type: 'error',
        message: 'Internal server error'
      }));
    }
  }
  
  return response;
}

// Handle admin commands
function handleAdminCommand(
  session: GameSession, 
  command: string, 
  data: any, 
  admin: Player
): void {
  switch (command) {
    case 'startGame':
      session.gameActive = true;
      session.calledNumbers = [];
      
      broadcastToSession(session, {
        type: 'gameStarted',
        message: 'Game started by admin',
        startedBy: admin.name,
        startedAt: new Date().toISOString(),
        gameType: session.type
      });
      
      console.log(`Game started by admin: ${admin.name}`);
      break;
      
    case 'resetGame':
      session.gameActive = false;
      session.calledNumbers = [];
      session.players.forEach(p => p.markedNumbers.clear());
      
      broadcastToSession(session, {
        type: 'gameReset',
        message: 'Game reset by admin',
        resetBy: admin.name,
        resetAt: new Date().toISOString()
      });
      
      console.log(`Game reset by admin: ${admin.name}`);
      break;
      
    case 'toggleAutoCall':
      session.autoCall = !session.autoCall;
      
      broadcastToSession(session, {
        type: 'autoCallToggled',
        autoCall: session.autoCall,
        toggledBy: admin.name
      });
      
      console.log(`Auto-call ${session.autoCall ? 'enabled' : 'disabled'} by admin: ${admin.name}`);
      break;
      
    case 'callRandomNumber':
      const number = generateRandomNumber(session.type, session.calledNumbers);
      const display = formatNumberDisplay(number, session.type);
      
      session.calledNumbers.push(number);
      session.lastCall = new Date();
      
      broadcastToSession(session, {
        type: 'numberCalled',
        number: number,
        display: display,
        totalCalled: session.calledNumbers.length,
        calledBy: admin.name,
        isAdminCall: true,
        timestamp: new Date().toISOString()
      });
      
      console.log(`Admin ${admin.name} called number: ${display}`);
      break;
      
    case 'kickPlayer':
      const playerToKick = session.players.get(data.playerId);
      if (playerToKick) {
        try {
          playerToKick.ws.close(1000, "Kicked by admin");
        } catch (error) {
          // Ignore
        }
        
        session.players.delete(data.playerId);
        
        broadcastToSession(session, {
          type: 'playerKicked',
          playerId: data.playerId,
          playerName: playerToKick.name,
          kickedBy: admin.name,
          reason: data.reason || 'No reason specified'
        });
        
        console.log(`Player ${playerToKick.name} kicked by admin: ${admin.name}`);
      }
      break;
      
    case 'changeGameType':
      session.type = data.gameType || '75ball';
      session.calledNumbers = [];
      session.players.forEach(p => p.markedNumbers.clear());
      
      broadcastToSession(session, {
        type: 'gameTypeChanged',
        newGameType: session.type,
        changedBy: admin.name,
        changedAt: new Date().toISOString()
      });
      
      console.log(`Game type changed to ${session.type} by admin: ${admin.name}`);
      break;
      
    case 'sendAnnouncement':
      broadcastToSession(session, {
        type: 'adminAnnouncement',
        message: data.message,
        from: admin.name,
        timestamp: new Date().toISOString()
      });
      
      console.log(`Announcement sent by admin ${admin.name}: ${data.message}`);
      break;
      
    case 'forceWin':
      const forcedPlayer = session.players.get(data.playerId);
      if (forcedPlayer) {
        const winAmount = calculateWinAmount(session, forcedPlayer.stake);
        
        broadcastToSession(session, {
          type: 'winAnnouncement',
          winner: {
            playerId: forcedPlayer.id,
            playerName: forcedPlayer.name,
            pattern: data.pattern || 'admin-forced',
            winAmount: winAmount,
            stake: forcedPlayer.stake,
            claimedAt: new Date().toISOString(),
            isForced: true,
            forcedBy: admin.name
          }
        });
        
        console.log(`Forced win for player ${forcedPlayer.name} by admin: ${admin.name}`);
      }
      break;
  }
}

// Verify win pattern
function verifyWin(session: GameSession, player: Player, pattern: string): boolean {
  // For simplicity, we'll trust the client's win detection for now
  // In production, you would want to verify the win server-side
  
  // Basic validation: check if player has marked all called numbers
  const allCalledMarked = session.calledNumbers.every(num => player.markedNumbers.has(num));
  
  if (!allCalledMarked) {
    console.log(`Win verification failed for ${player.name}: Not all called numbers marked`);
    return false;
  }
  
  // Additional pattern-specific validation can be added here
  console.log(`Win verified for ${player.name} with pattern: ${pattern}`);
  return true;
}

// Check for win (called when player marks a number)
function checkForWin(session: GameSession, player: Player): void {
  // This is a simplified check. In a real game, you'd check specific patterns
  const requiredNumbers = session.type === '30ball' ? 9 : 
                         session.type === '90ball' ? 15 : 
                         session.type === 'coverall' ? 45 : 25;
  
  if (player.markedNumbers.size >= requiredNumbers) {
    sendToPlayer(player, {
      type: 'winPossible',
      message: 'You may have a winning pattern! Check your board.'
    });
  }
}

// HTTP request handler
async function handleRequest(req: Request): Promise<Response> {
  const url = new URL(req.url);
  
  // Handle WebSocket upgrade
  if (req.headers.get("upgrade") === "websocket") {
    return handleWebSocketConnection(req);
  }
  
  // Handle API endpoints
  if (url.pathname === "/api/health") {
    return new Response(JSON.stringify({
      status: "healthy",
      timestamp: new Date().toISOString(),
      activeSessions: activeGames.size,
      totalPlayers: Array.from(activeGames.values())
        .reduce((sum, game) => sum + game.players.size, 0),
      version: "1.0.0"
    }), {
      headers: { "Content-Type": "application/json" },
    });
  }
  
  if (url.pathname === "/api/sessions") {
    const sessions = Array.from(activeGames.values()).map(session => ({
      id: session.id,
      type: session.type,
      gameActive: session.gameActive,
      playerCount: session.players.size,
      calledNumbers: session.calledNumbers.length,
      createdAt: session.createdAt,
      lastCall: session.lastCall
    }));
    
    return new Response(JSON.stringify({ sessions }), {
      headers: { "Content-Type": "application/json" },
    });
  }
  
  if (url.pathname === "/api/create-session") {
    const gameType = url.searchParams.get("type") || "75ball";
    const session = createGameSession(gameType);
    
    return new Response(JSON.stringify({
      sessionId: session.id,
      gameType: session.type,
      adminPassword: session.adminPassword,
      message: "Session created successfully"
    }), {
      headers: { "Content-Type": "application/json" },
    });
  }
  
  // Serve frontend files (for testing)
  if (url.pathname === "/" || url.pathname === "/index.html") {
    try {
      const html = await Deno.readTextFile("./frontend/index.html");
      return new Response(html, {
        headers: { "Content-Type": "text/html" },
      });
    } catch {
      // Return simple status page if file not found
      return new Response(`
        <!DOCTYPE html>
        <html>
          <head>
            <title>Assefa Digital Bingo Server</title>
            <style>
              body { font-family: Arial, sans-serif; text-align: center; padding: 50px; }
              h1 { color: #0d47a1; }
              .status { background: #f0f0f0; padding: 20px; border-radius: 10px; display: inline-block; }
            </style>
          </head>
          <body>
            <h1>🎯 Assefa Digital Bingo Server</h1>
            <div class="status">
              <p><strong>Status:</strong> 🟢 Running</p>
              <p><strong>Active Sessions:</strong> ${activeGames.size}</p>
              <p><strong>Total Players:</strong> ${Array.from(activeGames.values())
                .reduce((sum, game) => sum + game.players.size, 0)}</p>
              <p><strong>WebSocket Endpoint:</strong> ws://${req.headers.get('host')}/</p>
              <p><a href="/api/health">Health Check</a> | <a href="/api/sessions">Active Sessions</a></p>
            </div>
          </body>
        </html>
      `, {
        headers: { "Content-Type": "text/html" },
      });
    }
  }
  
  // CORS headers for API
  if (req.method === "OPTIONS") {
    return new Response(null, {
      headers: {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type",
      },
    });
  }
  
  // 404 for unknown routes
  return new Response("Not Found", { status: 404 });
}

// Start cleanup interval
setInterval(() => {
  for (const session of activeGames.values()) {
    cleanupDisconnectedPlayers(session);
  }
}, 30000); // Cleanup every 30 seconds

// Start server
const PORT = Deno.env.get("PORT") || "8000";
console.log(`🎮 Assefa Digital Bingo Server starting on port ${PORT}`);
console.log(`🔧 Admin password: ${ADMIN_PASSWORD}`);
console.log(`🌐 WebSocket endpoint: ws://localhost:${PORT}/`);
console.log(`📊 Health check: http://localhost:${PORT}/api/health`);

serve(handleRequest, { port: parseInt(PORT) });
