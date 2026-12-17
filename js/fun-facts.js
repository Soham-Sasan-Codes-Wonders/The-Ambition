const funFacts = [
    // Computing and AI
    "In 1947, engineers working on the Harvard Mark II taped a moth into their logbook, noting it as the \"first actual case of bug being found.\"", // Smithsonian National Museum of American History
    "Ada Lovelace published what is often called the first computer program in 1843, written for Charles Babbage's Analytical Engine, a machine that was never built.", // Science Museum, London
    "The term \"artificial intelligence\" first appeared in a 1955 proposal for a summer workshop at Dartmouth College, held in 1956.", // Dartmouth College
    "Alan Turing described his \"imitation game,\" now known as the Turing test, in a 1950 paper called \"Computing Machinery and Intelligence.\"", // Mind journal, 1950

    // Finance and economics
    "The Bank of England was founded in 1694 to lend money to the English government.", // Bank of England
    "The Bank of Canada opened in 1935. Before that, much of Canada's paper money was issued by chartered banks.", // Bank of Canada
    "The Dutch East India Company, founded in 1602, is often called the first company to sell shares that traded on a stock exchange.", // Encyclopaedia Britannica
    "China's Song dynasty issued the first government-backed paper money in the 11th century.", // Encyclopaedia Britannica

    // Astronomy
    "Sunlight takes about 8 minutes and 20 seconds to reach Earth.", // NASA
    "A day on Venus is longer than its year. It takes 243 Earth days to spin once and 225 Earth days to orbit the Sun.", // NASA
    "Jupiter's Great Red Spot is a storm wider than Earth.", // NASA
    "Voyager 1, launched in 1977, is the farthest human-made object from Earth.", // NASA JPL

    // Weather
    "Lightning often strikes the same place twice. The Empire State Building is hit roughly 20 to 25 times a year.", // NOAA National Weather Service
    "A lightning bolt can heat the air around it to about 28,000 \u00b0C, roughly five times hotter than the surface of the Sun.", // NOAA National Weather Service
    "The coldest air temperature ever measured on Earth was \u221289.2 \u00b0C, at Vostok Station in Antarctica in 1983.", // World Meteorological Organization
    "The coldest temperature ever recorded in North America was \u221263 \u00b0C, in Snag, Yukon, in 1947.", // Environment and Climate Change Canada

    // History
    "Cleopatra lived closer in time to the Moon landing than to the building of the Great Pyramid of Giza.", // Encyclopaedia Britannica
    "Teaching was happening at Oxford by 1096, more than two centuries before the Aztecs founded Tenochtitlan in 1325.", // University of Oxford
    "France carried out its last execution by guillotine in September 1977, a few months after Star Wars opened in the United States.", // Encyclopaedia Britannica
    "The shortest war on record, between Britain and Zanzibar in 1896, lasted under an hour.", // Encyclopaedia Britannica
];

var currentFunFact = ""; 

function selectAndStoreFunFact() {
    if (funFacts.length > 0) {
        const randomIndex = Math.floor(Math.random() * funFacts.length);
        currentFunFact = funFacts[randomIndex];
    } else {
        currentFunFact = "No fun facts right now.";
        console.warn("Fun fact list is empty in fun-facts.js.");
    }
}
function displayFunFactStaticallyOnPage() {
    const funFactSectionElement = document.getElementById('funFactSection');
    const funFactTextElement = document.getElementById('funFactText');
    const funFactTitleElement = funFactSectionElement ? funFactSectionElement.querySelector('h3') : null;

    if (!funFactSectionElement || !funFactTextElement) return;
    if (!currentFunFact) selectAndStoreFunFact();

    funFactSectionElement.style.visibility = 'visible';
    if (funFactTitleElement && !funFactTitleElement.classList.contains('matrix-text')) funFactTitleElement.classList.add('matrix-text');
    funFactTextElement.textContent = currentFunFact;
    if (!funFactTextElement.classList.contains('matrix-text')) funFactTextElement.classList.add('matrix-text');
}