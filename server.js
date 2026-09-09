const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
const { Server } = require('socket.io');
const http = require('http');
const dotenv = require('dotenv');
const drawingRoutes = require('./routes/drawingRoutes');

dotenv.config();

const app = express();
const server = http.createServer(app);
const io = new Server(server, { 
  cors: { 
    origin: '*' 
  } 
});

// Middleware
app.use(cors());
app.use(express.json());

// MongoDB Connection (optional, fallback if process.env.MONGO_URI is set)
if (process.env.MONGO_URI) {
  mongoose.connect(process.env.MONGO_URI)
    .then(() => console.log('MongoDB Connected'))
    .catch((err) => console.error('MongoDB Connection Failed:', err.message));
} else {
  console.log('Running in-memory room mode (No MONGO_URI configured)');
}

// API Routes
app.use('/api/drawings', drawingRoutes);

// Game state management
const gameRooms = new Map();
const generatedRooms = new Set();

// Room validation and registration endpoints
app.get('/api/rooms/check/:roomId', (req, res) => {
  const cleanId = (req.params.roomId || '').trim().toUpperCase();
  const exists = gameRooms.has(cleanId) || generatedRooms.has(cleanId);
  return res.json({ exists, roomId: cleanId });
});

app.post('/api/rooms/register', (req, res) => {
  const { roomId } = req.body || {};
  if (!roomId || typeof roomId !== 'string') {
    return res.status(400).json({ error: 'Room ID is required' });
  }
  const cleanId = roomId.trim().toUpperCase();
  generatedRooms.add(cleanId);
  return res.json({ success: true, roomId: cleanId });
});

const wordLists = {
  easy: ['Apple', 'House', 'Dog', 'Car', 'Tree', 'Cat', 'Sun', 'Book', 'Fish', 'Bird', 'Star', 'Cup', 'Hat', 'Key', 'Moon', 'Cloud', 'Smile', 'Flower', 'Ball', 'Chair'],
  medium: ['Airplane', 'Elephant', 'Mountain', 'Restaurant', 'Football', 'Guitar', 'Bicycle', 'Camera', 'Rocket', 'Volcano', 'Penguin', 'Telescope', 'Castle', 'Dragon', 'Robot', 'Scissors', 'Piano', 'Spider', 'Kangaroo', 'Octopus'],
  hard: ['Quantum Physics', 'Photosynthesis', 'Globalization', 'Cryptocurrency', 'Artificial Intelligence', 'Aristotle', 'Schizophrenia', 'Existentialism', 'Microbiology', 'Nebula', 'Ecosystem', 'Hieroglyphics', 'Renaissance', 'Procrastination', 'Hallucination', 'Camouflage', 'Bioluminescence', 'Architecture', 'Chameleon', 'Hypothesis']
};

function getWordOptions() {
  const getMultipleRandom = (arr, num) => {
    const shuffled = [...arr].sort(() => 0.5 - Math.random());
    return shuffled.slice(0, num);
  };
  return {
    easy: getMultipleRandom(wordLists.easy, 3),
    medium: getMultipleRandom(wordLists.medium, 3),
    hard: getMultipleRandom(wordLists.hard, 3)
  };
}

function getWordHint(word) {
  if (!word) return '';
  const len = word.length;
  const chars = word.split('');

  let revealCount = 1;
  if (len >= 6 && len <= 10) {
    revealCount = 2;
  } else if (len > 10) {
    revealCount = 3;
  }

  const indicesToReveal = new Set();
  if (revealCount >= 1) indicesToReveal.add(0);
  if (revealCount >= 2) indicesToReveal.add(Math.floor(len / 2));
  if (revealCount >= 3) indicesToReveal.add(len - 1);

  return chars.map((char, index) => {
    if (char === ' ') return '   ';
    if (indicesToReveal.has(index)) return char.toUpperCase();
    return '_';
  }).join(' ');
}

function getUsersArray(room) {
  if (!room) return [];
  const hostId = (room.users.has(room.creator) ? room.creator : room.playerOrder[0]) || null;
  return Array.from(room.users.values()).map(u => ({
    ...u,
    isCreator: u.id === hostId
  }));
}

function getCurrentDrawer(room) {
  if (!room || !room.playerOrder.length || room.gameState === 'waiting' || room.gameState === 'ended') return null;
  const drawerId = room.playerOrder[room.currentDrawerIndex];
  return room.users.get(drawerId) || null;
}

function clearTimers(room) {
  if (room.timer) clearTimeout(room.timer);
  if (room.timerInterval) clearInterval(room.timerInterval);
  room.timer = null;
  room.timerInterval = null;
}

function resetUserStates(room) {
  for (const user of room.users.values()) {
    user.hasGuessed = false;
  }
  room.guessedUsers = [];
}

function calculatePoints(startTime) {
  const timeElapsed = (Date.now() - startTime) / 1000;
  const maxPoints = 100;
  const minPoints = 50;
  return Math.max(minPoints, maxPoints - Math.floor(timeElapsed / 2));
}

function updateRoomState(roomId) {
  const room = gameRooms.get(roomId);
  if (!room) return;

  const currentDrawer = getCurrentDrawer(room);
  const usersArray = getUsersArray(room);

  // Send state to room. Mask currentWord for non-drawers!
  for (const [socketId, user] of room.users.entries()) {
    const isDrawer = socketId === currentDrawer?.id;
    io.to(socketId).emit('roomState', {
      users: usersArray,
      gameState: room.gameState,
      currentRound: room.currentRound,
      maxRounds: room.maxRounds,
      currentWord: isDrawer ? room.currentWord : '',
      wordHint: isDrawer ? '' : (room.currentWord ? getWordHint(room.currentWord) : ''),
      currentWordLength: room.currentWord ? room.currentWord.length : 0,
      currentDrawer: currentDrawer ? { id: currentDrawer.id, username: currentDrawer.username } : null,
      timeLeft: room.timeLeft,
      roomId: roomId,
      isCreator: socketId === room.creator
    });
  }
}

function startTurn(roomId) {
  const room = gameRooms.get(roomId);
  if (!room || room.users.size === 0) return;

  // 1. Transition game state to wordSelection FIRST
  room.gameState = 'wordSelection';

  if (room.currentDrawerIndex >= room.playerOrder.length) {
    room.currentDrawerIndex = 0;
  }

  const drawerId = room.playerOrder[room.currentDrawerIndex];
  const drawer = room.users.get(drawerId);
  if (!drawer) return;

  room.currentDrawer = drawer;
  room.guessedUsers = [];
  room.currentWord = null;
  room.canvasHistory = []; // Clear canvas for new turn

  // Clear canvas on all clients
  io.to(roomId).emit('clear');

  // Generate word options
  const wordOptions = getWordOptions();

  // Broadcast turn started to everyone in room (with wordOptions for drawer)
  io.to(roomId).emit('turnStarted', {
    drawerId: drawer.id,
    drawerName: drawer.username,
    wordOptions: wordOptions
  });

  // Emit directly to drawer socket as well
  io.to(drawer.id).emit('yourTurn', wordOptions);

  updateRoomState(roomId);
}

function endTurn(roomId) {
  const room = gameRooms.get(roomId);
  if (!room) return;

  clearTimers(room);

  // Award drawer points if guessers got it right
  if (room.currentDrawer) {
    const drawer = room.users.get(room.currentDrawer.id);
    if (drawer) {
      const correctGuesses = room.guessedUsers ? room.guessedUsers.length : 0;
      drawer.score += correctGuesses * 20;
    }
  }

  // Move to next player in order
  room.currentDrawerIndex = (room.currentDrawerIndex + 1) % (room.playerOrder.length || 1);

  const isRoundComplete = room.currentDrawerIndex === 0;

  if (isRoundComplete) {
    if (room.currentRound >= room.maxRounds) {
      // Game Over
      room.gameState = 'ended';
      io.to(roomId).emit('gameEnded', getUsersArray(room));
      gameRooms.delete(roomId);
    } else {
      // Next Round
      room.currentRound++;
      room.gameState = 'waiting';
      io.to(roomId).emit('roundEnded', {
        users: getUsersArray(room),
        currentRound: room.currentRound - 1,
        maxRounds: room.maxRounds
      });

      setTimeout(() => {
        if (gameRooms.has(roomId)) {
          resetUserStates(room);
          startTurn(roomId);
        }
      }, 4000);
    }
  } else {
    // Next player turn in current round
    startTurn(roomId);
  }

  updateRoomState(roomId);
}

io.on('connection', (socket) => {
  console.log('A user connected:', socket.id);

  // Check if room exists (for join validation)
  socket.on('checkRoom', (rawRoomId, callback) => {
    const roomId = (rawRoomId || '').trim().toUpperCase();
    const exists = gameRooms.has(roomId) || generatedRooms.has(roomId);
    if (typeof callback === 'function') {
      callback({ exists, roomId });
    }
  });

  socket.on('registerRoom', (rawRoomId, callback) => {
    const roomId = (rawRoomId || '').trim().toUpperCase();
    if (roomId) {
      generatedRooms.add(roomId);
    }
    if (typeof callback === 'function') {
      callback({ success: true, roomId });
    }
  });

  // Join or Create Room
  socket.on('joinRoom', (rawRoomId, username, isCreating = false) => {
    if (!rawRoomId || !username) return;
    const roomId = rawRoomId.trim().toUpperCase();

    // Check if room exists / was generated
    const isRoomValid = gameRooms.has(roomId) || generatedRooms.has(roomId);
    if (!isCreating && !isRoomValid) {
      console.log(`Rejecting join: room ${roomId} was not generated or does not exist`);
      socket.emit('roomError', 'Room not found. Please enter correct code.');
      return;
    }

    socket.join(roomId);
    socket.roomId = roomId;

    // Initialize room if missing
    if (!gameRooms.has(roomId)) {
      generatedRooms.add(roomId);
      gameRooms.set(roomId, {
        roomId: roomId,
        users: new Map(),
        creator: socket.id,
        gameState: 'waiting',
        currentRound: 0,
        maxRounds: 3,
        currentDrawerIndex: 0,
        playerOrder: [],
        timer: null,
        timerInterval: null,
        currentWord: null,
        timeLeft: 0,
        startTime: null,
        guessedUsers: [],
        canvasHistory: []
      });
    }

    const room = gameRooms.get(roomId);

    if (!room.creator || room.users.size === 0 || !room.users.has(room.creator)) {
      room.creator = socket.id;
    }

    // Prevent duplicate usernames in same room
    let finalUsername = username.trim();
    const existingUsernames = Array.from(room.users.values()).map(u => u.username);
    if (existingUsernames.includes(finalUsername)) {
      let count = 2;
      while (existingUsernames.includes(`${finalUsername} (${count})`)) {
        count++;
      }
      finalUsername = `${finalUsername} (${count})`;
    }

    room.users.set(socket.id, {
      id: socket.id,
      username: finalUsername,
      score: 0,
      hasGuessed: false
    });

    if (!room.playerOrder.includes(socket.id)) {
      room.playerOrder.push(socket.id);
    }

    console.log(`${finalUsername} (${socket.id}) joined room ${roomId}`);

    // Notify room about new user
    socket.to(roomId).emit('userJoined', {
      users: getUsersArray(room),
      newUser: { id: socket.id, username: finalUsername }
    });

    // Send canvas history to late joiners
    if (room.canvasHistory && room.canvasHistory.length > 0) {
      socket.emit('canvasHistory', room.canvasHistory);
    }

    // Update room state for all users
    updateRoomState(roomId);
  });

  // Start Game
  socket.on('startGame', (rawRoomId, maxRounds = 3) => {
    const roomId = (typeof rawRoomId === 'string' && rawRoomId.trim() ? rawRoomId.trim().toUpperCase() : socket.roomId || '').trim().toUpperCase();
    const room = gameRooms.get(roomId);
    if (!room) return;

    if (!room.users.has(socket.id)) {
      socket.emit('newMessage', {
        isSystem: true,
        message: '⚠️ You must be in the room to start the game.'
      });
      return;
    }

    if (room.users.size < 2) {
      socket.emit('newMessage', {
        isSystem: true,
        message: '⚠️ At least 2 players are required to start the game!'
      });
      return;
    }

    if (room.gameState !== 'waiting') {
      return;
    }

    room.currentRound = 1;
    room.currentDrawerIndex = 0;
    room.maxRounds = Number(maxRounds) || 3;
    resetUserStates(room);

    io.to(roomId).emit('gameStarted', {
      currentRound: room.currentRound,
      maxRounds: room.maxRounds
    });

    startTurn(roomId);
  });

  // Restart Game / Play Again
  socket.on('restartGame', (rawRoomId) => {
    const roomId = (typeof rawRoomId === 'string' && rawRoomId.trim() ? rawRoomId.trim().toUpperCase() : socket.roomId || '').trim().toUpperCase();
    const room = gameRooms.get(roomId);
    if (!room) return;

    room.gameState = 'waiting';
    room.currentRound = 0;
    room.currentDrawerIndex = 0;
    for (const user of room.users.values()) {
      user.score = 0;
      user.hasGuessed = false;
    }
    room.canvasHistory = [];
    io.to(roomId).emit('clear');
    updateRoomState(roomId);
  });

  // Word Selection by Drawer
  socket.on('selectWord', ({ roomId, word }) => {
    const room = gameRooms.get(roomId);
    if (!room) return;
    const currentDrawer = getCurrentDrawer(room);

    if (room.gameState === 'wordSelection' && currentDrawer && socket.id === currentDrawer.id) {
      room.currentWord = word;
      room.gameState = 'drawing';
      room.guessedUsers = [];
      room.startTime = Date.now();

      clearTimers(room);

      room.timeLeft = 60;
      room.timer = setTimeout(() => endTurn(roomId), 60000);

      room.timerInterval = setInterval(() => {
        room.timeLeft--;
        io.to(roomId).emit('timerUpdate', room.timeLeft);

        if (room.timeLeft <= 0) {
          clearInterval(room.timerInterval);
        }
      }, 1000);

      // Send full word to drawer ONLY
      socket.emit('wordSelected', {
        word: word,
        drawerId: currentDrawer.id,
        timeLeft: 60
      });

      // Send masked word hint to all other guessers
      socket.to(roomId).emit('wordSelected', {
        wordHint: getWordHint(word),
        wordLength: word.length,
        drawerId: currentDrawer.id,
        timeLeft: 60
      });

      updateRoomState(roomId);
    }
  });

  // Real-time Chat / Guessing
  socket.on('sendMessage', ({ roomId, message, username }) => {
    const room = gameRooms.get(roomId);
    if (!room || !room.currentWord) return;

    const user = room.users.get(socket.id);
    const currentDrawer = getCurrentDrawer(room);

    // Ignore if sender is drawer or has already guessed correctly
    if (!user || user.hasGuessed || socket.id === currentDrawer?.id) {
      return;
    }

    const cleanMsg = message.trim();
    const isCorrect = cleanMsg.toLowerCase() === room.currentWord.toLowerCase();

    if (isCorrect) {
      const points = calculatePoints(room.startTime);
      user.score += points;
      user.hasGuessed = true;
      room.guessedUsers.push(socket.id);

      io.to(roomId).emit('newMessage', {
        username: user.username,
        message: 'guessed the word!',
        isCorrect: true,
        points: points,
        isSystem: false
      });

      io.to(roomId).emit('correctGuess', {
        username: user.username,
        points: points,
        users: getUsersArray(room),
        isRoundOver: room.guessedUsers.length >= room.users.size - 1
      });

      updateRoomState(roomId);

      // End turn early if all non-drawers guessed correctly
      if (room.guessedUsers.length >= room.users.size - 1) {
        endTurn(roomId);
      }
    } else {
      io.to(roomId).emit('newMessage', {
        username: user.username,
        message: cleanMsg,
        isCorrect: false,
        isSystem: false
      });
    }
  });

  // Drawing Events
  socket.on('draw', (data) => {
    const room = gameRooms.get(data.roomId);
    if (room && socket.id === room.currentDrawer?.id) {
      room.canvasHistory.push({ type: 'draw', ...data });
      socket.to(data.roomId).emit('draw', data);
    }
  });

  socket.on('shape', (data) => {
    const room = gameRooms.get(data.roomId);
    if (room && socket.id === room.currentDrawer?.id) {
      room.canvasHistory.push({ type: 'shape', ...data });
      socket.to(data.roomId).emit('shape', data);
    }
  });

  socket.on('fill', (data) => {
    const room = gameRooms.get(data.roomId);
    if (room && socket.id === room.currentDrawer?.id) {
      room.canvasHistory.push({ type: 'fill', ...data });
      socket.to(data.roomId).emit('fill', data);
    }
  });

  socket.on('text', (data) => {
    const room = gameRooms.get(data.roomId);
    if (room && socket.id === room.currentDrawer?.id) {
      room.canvasHistory.push({ type: 'text', ...data });
      socket.to(data.roomId).emit('text', data);
    }
  });

  socket.on('clear', (roomId) => {
    const room = gameRooms.get(roomId);
    if (room && socket.id === room.currentDrawer?.id) {
      room.canvasHistory = [];
      socket.to(roomId).emit('clear');
    }
  });

  socket.on('undo', (roomId) => {
    const room = gameRooms.get(roomId);
    if (room && socket.id === room.currentDrawer?.id && room.canvasHistory.length > 0) {
      room.canvasHistory.pop();
      io.to(roomId).emit('canvasHistory', room.canvasHistory);
    }
  });

  // Handle Disconnect & Host Migration
  socket.on('disconnect', () => {
    console.log('A user disconnected:', socket.id);

    for (const [roomId, room] of gameRooms.entries()) {
      if (room.users.has(socket.id)) {
        const username = room.users.get(socket.id).username;
        const isWasDrawer = socket.id === room.currentDrawer?.id;
        const isWasCreator = socket.id === room.creator;

        room.users.delete(socket.id);
        room.playerOrder = room.playerOrder.filter(id => id !== socket.id);

        // Host Migration: If creator left but room has remaining players, assign new creator!
        if (isWasCreator && room.users.size > 0) {
          room.creator = room.playerOrder[0];
          console.log(`Room ${roomId}: New creator assigned -> ${room.creator}`);
        }

        io.to(roomId).emit('userLeft', {
          userId: socket.id,
          username,
          users: getUsersArray(room)
        });

        // Clean up empty room
        if (room.users.size === 0) {
          clearTimers(room);
          gameRooms.delete(roomId);
          generatedRooms.delete(roomId);
          console.log(`Room ${roomId} deleted because all players left.`);
        } else if (isWasDrawer && room.gameState === 'drawing') {
          // If active drawer disconnected mid-turn, end turn
          endTurn(roomId);
        } else {
          updateRoomState(roomId);
        }
      }
    }
  });
});

// Start Server
const PORT = process.env.PORT || 5000;
server.listen(PORT, () => console.log(`Server running on port ${PORT}`));

//       username,
//       users: Array.from(room.users.values())
//     });
    
//     // Send current room state to the new user
//     socket.emit('roomState', {
//       users: Array.from(room.users.values()),
//       gameState: room.gameState,
//       currentRound: room.currentRound,
//       currentWord: room.currentWord,
//       currentDrawer: room.currentDrawer,
//       timeLeft: room.timeLeft
//     });
//   });

//   // Drawing events - only broadcast to same room
//   socket.on('draw', (data) => {
//     if (data.roomId) {
//       socket.to(data.roomId).emit('draw', data);
//     }
//   });

//   socket.on('clear', (roomId) => {
//     if (roomId) {
//       socket.to(roomId).emit('clear');
//     }
//   });

//   // Game control events
//   socket.on('startGame', (roomId) => {
//     const room = gameRooms.get(roomId);
//     if (room && socket.id === room.creator && room.gameState === 'waiting') {
//       room.gameState = 'wordSelection';
//       room.currentRound++;
//       io.to(roomId).emit('gameStarted', room.currentRound);
//     }
//   });

//   socket.on('selectWord', ({ roomId, difficulty }) => {
//     const room = gameRooms.get(roomId);
//     if (room && room.gameState === 'wordSelection') {
//       const words = wordLists[difficulty] || wordLists.easy;
//       const randomWord = words[Math.floor(Math.random() * words.length)];
      
//       room.currentWord = randomWord;
//       room.gameState = 'drawing';
//       room.currentDrawer = socket.id;
//       room.guessedUsers = [];
//       room.startTime = Date.now();
      
//       // Set timer for 60 seconds
//       room.timer = setTimeout(() => {
//         endRound(roomId);
//       }, 60000);
      
//       io.to(roomId).emit('wordSelected', {
//         word: randomWord,
//         drawerId: socket.id,
//         timeLeft: 60
//       });
      
//       // Send timer updates every second
//       let secondsLeft = 60;
//       const timerInterval = setInterval(() => {
//         secondsLeft--;
//         room.timeLeft = secondsLeft;
//         io.to(roomId).emit('timerUpdate', secondsLeft);
        
//         if (secondsLeft <= 0) {
//           clearInterval(timerInterval);
//         }
//       }, 1000);
//     }
//   });

//   socket.on('sendMessage', ({ roomId, message, username }) => {
//     const room = gameRooms.get(roomId);
//     if (!room || !room.currentWord) return;
    
//     const user = room.users.get(socket.id);
//     if (!user || user.hasGuessed) return;
    
//     const isCorrect = message.toLowerCase() === room.currentWord.toLowerCase();
    
//     io.to(roomId).emit('newMessage', { 
//       username, 
//       message, 
//       isCorrect,
//       isSystem: false
//     });
    
//     if (isCorrect) {
//       const points = calculatePoints(room.startTime);
//       user.score += points;
//       user.hasGuessed = true;
//       room.guessedUsers.push(socket.id);
      
//       io.to(roomId).emit('correctGuess', { 
//         username, 
//         points,
//         users: Array.from(room.users.values())
//       });
      
//       // If all users guessed, end round early
//       if (room.guessedUsers.length === room.users.size - 1) {
//         endRound(roomId);
//       }
//     }
//   });

//   // Handle disconnection
//   socket.on('disconnect', () => {
//     console.log('A user disconnected:', socket.id);
    
//     for (const [roomId, room] of gameRooms.entries()) {
//       if (room.users.has(socket.id)) {
//         const username = room.users.get(socket.id).username;
//         room.users.delete(socket.id);
        
//         io.to(roomId).emit('userLeft', {
//           userId: socket.id,
//           username,
//           users: Array.from(room.users.values())
//         });
        
//         // If creator leaves, end game
//         if (room.creator === socket.id) {
//           clearTimeout(room.timer);
//           io.to(roomId).emit('gameEnded');
//           gameRooms.delete(roomId);
//         }
//       }
//     }
//   });

//   // Helper functions
//   function endRound(roomId) {
//     const room = gameRooms.get(roomId);
//     if (!room) return;
    
//     clearTimeout(room.timer);
    
//     // Award drawer points
//     if (room.currentDrawer && room.users.has(room.currentDrawer)) {
//       const drawer = room.users.get(room.currentDrawer);
//       drawer.score += room.guessedUsers.length * 20;
//     }
    
//     io.to(roomId).emit('roundEnded', {
//       word: room.currentWord,
//       users: Array.from(room.users.values())
//     });
    
//     // Prepare next round or end game
//     if (room.currentRound >= room.maxRounds) {
//       io.to(roomId).emit('gameEnded', Array.from(room.users.values()));
//       gameRooms.delete(roomId);
//     } else {
//       room.gameState = 'waiting';
//       room.currentWord = null;
//       room.currentDrawer = null;
//       room.guessedUsers = [];
      
//       // Reset guess status for next round
//       for (const user of room.users.values()) {
//         user.hasGuessed = false;
//       }
//     }
//   }

//   function calculatePoints(startTime) {
//     const timeElapsed = (Date.now() - startTime) / 1000;
//     const maxPoints = 100;
//     const minPoints = 50;
//     return Math.max(minPoints, maxPoints - Math.floor(timeElapsed / 2));
//   }
// });

// // Start Server
// const PORT = process.env.PORT || 5000;
// server.listen(PORT, () => console.log(`Server running on port ${PORT}`));

// const express = require('express');
// const mongoose = require('mongoose');
// const cors = require('cors');
// const { Server } = require('socket.io');
// const http = require('http');
// const dotenv = require('dotenv');
// const drawingRoutes = require('./routes/drawingRoutes');

// dotenv.config();

// const app = express();
// const server = http.createServer(app);
// const io = new Server(server, { 
//   cors: { 
//     origin: '*' 
//   } 
// });

// // Middleware
// app.use(cors());
// app.use(express.json());

// // MongoDB Connection
// mongoose.connect(process.env.MONGO_URI)
//   .then(() => console.log('MongoDB Connected'))
//   .catch((err) => console.error('MongoDB Connection Failed:', err));

// // API Routes
// app.use('/api/drawings', drawingRoutes);

// // Store active rooms and their users (optional, for tracking)
// const activeRooms = new Map();

// // Socket.IO Logic with Room Support
// io.on('connection', (socket) => {
//   console.log('A user connected:', socket.id);

//   // Join a room
//   socket.on('joinRoom', (roomId, username) => {
//     socket.join(roomId);
    
//     // Track room users (optional)
//     if (!activeRooms.has(roomId)) {
//       activeRooms.set(roomId, new Set());
//     }
//     activeRooms.get(roomId).add(socket.id);
    
//     console.log(`${username || 'Anonymous'} joined room: ${roomId}`);
    
//     // Notify others in the room about new user
//     socket.to(roomId).emit('userJoined', { 
//       userId: socket.id, 
//       username: username || 'Anonymous' 
//     });
    
//     // Send current room users to the new user (optional)
//     const usersInRoom = Array.from(activeRooms.get(roomId))
//       .filter(id => id !== socket.id);
//     socket.emit('roomUsers', usersInRoom);
//   });

//   // Drawing events - only broadcast to same room
//   socket.on('draw', (data) => {
//     if (data.roomId) {
//       socket.to(data.roomId).emit('draw', data); // Broadcast to room except sender
//     }
//   });

//   socket.on('clear', (roomId) => {
//     if (roomId) {
//       socket.to(roomId).emit('clear'); // Broadcast clear to room
//     }
//   });

//   // Handle disconnection
//   socket.on('disconnect', () => {
//     console.log('A user disconnected:', socket.id);
    
//     // Remove user from room tracking (optional)
//     for (const [roomId, users] of activeRooms.entries()) {
//       if (users.has(socket.id)) {
//         users.delete(socket.id);
//         socket.to(roomId).emit('userLeft', socket.id);
        
//         // Clean up empty rooms
//         if (users.size === 0) {
//           activeRooms.delete(roomId);
//         }
//         break;
//       }
//     }
//   });

//   // Optional: Room management events
//   socket.on('leaveRoom', (roomId) => {
//     socket.leave(roomId);
//     if (activeRooms.has(roomId)) {
//       activeRooms.get(roomId).delete(socket.id);
//       socket.to(roomId).emit('userLeft', socket.id);
//     }
//   });
// });

// // Start Server
// const PORT = process.env.PORT || 5000;
// server.listen(PORT, () => console.log(`Server running on port ${PORT}`));

// const express = require('express');
// const mongoose = require('mongoose');
// const cors = require('cors');
// const { Server } = require('socket.io');
// const http = require('http');
// const dotenv = require('dotenv');
// const drawingRoutes = require('./routes/drawingRoutes');

// dotenv.config();

// const app = express();
// const server = http.createServer(app);
// const io = new Server(server, { 
//   cors: { 
//     origin: '*' 
//   } 
// });

// // Middleware
// app.use(cors());
// app.use(express.json());

// // MongoDB Connection
// mongoose.connect(process.env.MONGO_URI)
//   .then(() => console.log('MongoDB Connected'))
//   .catch((err) => console.error('MongoDB Connection Failed:', err));

// // API Routes
// app.use('/api/drawings', drawingRoutes);

// // Store active rooms and their users (optional, for tracking)
// const activeRooms = new Map();

// // Socket.IO Logic with Room Support
// io.on('connection', (socket) => {
//   console.log('A user connected:', socket.id);

//   // Join a room
//   socket.on('joinRoom', (roomId, username) => {
//     socket.join(roomId);
    
//     // Track room users (optional)
//     if (!activeRooms.has(roomId)) {
//       activeRooms.set(roomId, new Set());
//     }
//     activeRooms.get(roomId).add(socket.id);
    
//     console.log(`${username || 'Anonymous'} joined room: ${roomId}`);
    
//     // Notify others in the room about new user
//     socket.to(roomId).emit('userJoined', { 
//       userId: socket.id, 
//       username: username || 'Anonymous' 
//     });
    
//     // Send current room users to the new user (optional)
//     const usersInRoom = Array.from(activeRooms.get(roomId))
//       .filter(id => id !== socket.id);
//     socket.emit('roomUsers', usersInRoom);
//   });

//   // Drawing events - only broadcast to same room
//   socket.on('draw', (data) => {
//     if (data.roomId) {
//       socket.to(data.roomId).emit('draw', data); // Broadcast to room except sender
//     }
//   });

//   socket.on('clear', (roomId) => {
//     if (roomId) {
//       socket.to(roomId).emit('clear'); // Broadcast clear to room
//     }
//   });

//   // Handle disconnection
//   socket.on('disconnect', () => {
//     console.log('A user disconnected:', socket.id);
    
//     // Remove user from room tracking (optional)
//     for (const [roomId, users] of activeRooms.entries()) {
//       if (users.has(socket.id)) {
//         users.delete(socket.id);
//         socket.to(roomId).emit('userLeft', socket.id);
        
//         // Clean up empty rooms
//         if (users.size === 0) {
//           activeRooms.delete(roomId);
//         }
//         break;
//       }
//     }
//   });

//   // Optional: Room management events
//   socket.on('leaveRoom', (roomId) => {
//     socket.leave(roomId);
//     if (activeRooms.has(roomId)) {
//       activeRooms.get(roomId).delete(socket.id);
//       socket.to(roomId).emit('userLeft', socket.id);
//     }
//   });
// });

// // Start Server
// const PORT = process.env.PORT || 5000;
// server.listen(PORT, () => console.log(`Server running on port ${PORT}`));


 // // function endTurn(roomId) {
  //   const room = gameRooms.get(roomId);
  //   if (!room) return;
    
  //   clearTimers(room);
    
  //   // Award drawer points
  //   if (room.currentDrawer) {
  //     const drawer = room.users.get(room.currentDrawer.id);
  //     if (drawer) {
  //       const correctGuesses = room.guessedUsers ? room.guessedUsers.length : 0;
  //       drawer.score += correctGuesses * 20;
  //     }
  //   }
    
  //   // Move to next player in order
  //   room.currentDrawerIndex = (room.currentDrawerIndex + 1) % room.playerOrder.length;
    
  //   // Check if round is complete (all players have drawn)
  //   if (room.currentDrawerIndex === 0) {
  //     // Round completed
  //     if (room.currentRound >= room.maxRounds) {
  //       io.to(roomId).emit('gameEnded', getUsersArray(room));
  //       gameRooms.delete(roomId);
  //     } else {
  //       room.currentRound++;
  //       room.gameState = 'waiting';
  //       io.to(roomId).emit('roundEnded', {
  //         users: getUsersArray(room),
  //         currentRound: room.currentRound
  //       });
  //     }
  //   } else {
  //     // Start next turn
  //     startTurn(roomId);
  //   }
  //      updateRoomState(roomId);
  // }

  // socket.on('roundEnded', ({ roomId, users }) => {
  //   const room = gameRooms.get(roomId);
  //   if (!room) return;
  
  //   // Increment round and drawer index
  //   if (room.currentRound < room.maxRounds) {
  //     room.currentRound += 1;
  //     room.currentDrawerIndex = (room.currentDrawerIndex + 1) % room.users.size;
  
  //     // Correctly get drawer from Map
  //     const userArray = Array.from(room.users.values());
  //     room.currentDrawer = userArray[room.currentDrawerIndex];
  
  //     // Notify players
  //     io.to(roomId).emit('roundStarted', {
  //       currentRound: room.currentRound,
  //       drawerId: room.currentDrawer.id,
  //     });
  
  //     // Tell the drawer to pick a word
  //     io.to(room.currentDrawer.id).emit('yourTurn');
  
  //     // Broadcast turn started
  //     io.to(roomId).emit('turnStarted', {
  //       drawerId: room.currentDrawer.id,
  //       drawerName: room.currentDrawer.username,
  //     });
  
  //     updateRoomState(roomId);
  //   } else {
  //     // Game Over
  //     io.to(roomId).emit('gameOver', {
  //       finalScores: users,
  //       message: "🎉 The game has ended! Final scores are calculated.",
  //     });
  //   }
  // });
   // Game control events
  // socket.on('startGame', (roomId, maxRounds) => {
  //   const room = gameRooms.get(roomId);
  //   if (room && socket.id === room.creator && room.gameState === 'waiting') {
  //     room.gameState = 'wordSelection';
  //     room.currentRound = 1;
  //     room.currentDrawerIndex = 0;
  //     room.maxRounds = maxRounds;
  //     resetUserStates(room);
      
  //     // Set first drawer (creator)
  //     room.currentDrawer = room.users.get(room.creator);
      
  //     io.to(roomId).emit('gameStarted', { 
  //       currentRound: room.currentRound,
  //       maxRounds: room.maxRounds
  //     });
      
  //     // Notify first drawer
  //     io.to(room.creator).emit('yourTurn');
  //     io.to(roomId).emit('turnStarted', {
  //       drawerId: room.creator,
  //       drawerName: room.currentDrawer.username
  //     });
      
  //     updateRoomState(roomId);
  //   }
  // });