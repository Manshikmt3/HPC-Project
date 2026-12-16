#include "TLE.h"

#include <algorithm>
#include <array>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstdlib>
#include <ctime>
#include <filesystem>
#include <fstream>
#include <iomanip>
#include <iostream>
#include <limits>
#include <map>
#include <omp.h>
#include <sstream>
#include <stdexcept>
#include <string>
#include <thread>
#include <tuple>
#include <unordered_map>
#include <unordered_set>
#include <utility>
#include <vector>

namespace {

constexpr const char* resultsHeader =
    "benchmark_id,timestamp_utc,workload,algorithm,implementation,satellite_count,"
    "epoch_utc,collision_threshold_km,thread_count,repetition,execution_time_ms,"
    "median_time_ms,variation_ms,speedup,parallel_efficiency_pct,validation_status,"
    "hardware,compiler";

struct Satellite {
    std::string name;
    std::string id;
    TLE tle;
};

struct TleRecordVersion {
    std::string line1;
    std::string line2;
    double epochJulianDate;
};

struct TleCatalogStats {
    std::size_t totalRecords = 0;
    std::size_t uniqueNoradIds = 0;
    std::size_t exactDuplicatesRemoved = 0;
    std::size_t alternateEpochsSkipped = 0;
};

struct Position {
    std::array<double, 3> xyz{};
    bool valid = false;
};

struct PairIndex {
    int a;
    int b;
};

struct Collision {
    int a;
    int b;
    double distanceKm;
    std::string satelliteIdA;
    std::string satelliteIdB;
};

struct TimedRuns {
    std::vector<double> samples;
    std::vector<Position> output;
    double medianMs = 0.0;
    double variationMs = 0.0;
};

struct CollisionRuns {
    std::vector<double> samples;
    std::vector<Collision> output;
    double medianMs = 0.0;
    double variationMs = 0.0;
};

struct Options {
    std::string workload;
    std::string implementation;
    std::string algorithm;
    std::string tlePath;
    std::string epoch;
    std::string referencePath;
    std::string resultsPath = "public/data/hpc-results.csv";
    std::string positionsPath;
    int count = 500;
    int threads = 1;
    int repetitions = 5;
    double thresholdKm = 50.0;
    double toleranceKm = 0.001;
};

std::string trim(std::string value) {
    const auto first = value.find_first_not_of(" \t\r\n");
    if (first == std::string::npos) return {};
    const auto last = value.find_last_not_of(" \t\r\n");
    return value.substr(first, last - first + 1);
}

bool validNoradId(const std::string& id) {
    if (id.size() != 5) return false;
    const bool alpha5 = id[0] >= 'A' && id[0] <= 'Z' &&
        id[0] != 'I' && id[0] != 'O';
    const std::size_t firstDigit = alpha5 ? 1 : 0;
    if (!alpha5 && !(id[0] >= '0' && id[0] <= '9')) return false;
    for (std::size_t index = firstDigit; index < id.size(); ++index) {
        if (id[index] < '0' || id[index] > '9') return false;
    }
    return true;
}

bool validTleChecksum(const std::string& line) {
    if (line.size() != 69 || line[68] < '0' || line[68] > '9') return false;
    int sum = 0;
    for (std::size_t index = 0; index < 68; ++index) {
        if (line[index] >= '0' && line[index] <= '9') {
            sum += line[index] - '0';
        } else if (line[index] == '-') {
            ++sum;
        }
    }
    return sum % 10 == line[68] - '0';
}

std::string csvEscape(const std::string& value) {
    std::string escaped = "\"";
    for (const char character : value) {
        if (character == '"') escaped += '"';
        escaped += character;
    }
    escaped += '"';
    return escaped;
}

std::string timestampUtc() {
    const auto now = std::chrono::system_clock::now();
    const std::time_t time = std::chrono::system_clock::to_time_t(now);
    std::tm utc{};
#ifdef _WIN32
    gmtime_s(&utc, &time);
#else
    gmtime_r(&time, &utc);
#endif
    std::ostringstream result;
    result << std::put_time(&utc, "%Y-%m-%dT%H:%M:%SZ");
    return result.str();
}

std::string compilerInfo() {
#ifdef __VERSION__
    return std::string("GCC ") + __VERSION__;
#else
    return "Unknown C++ compiler";
#endif
}

std::string hardwareInfo() {
    std::ostringstream value;
    value << omp_get_num_procs() << " logical CPU(s)";
    return value.str();
}

long long daysFromCivil(int year, unsigned month, unsigned day) {
    year -= month <= 2;
    const int era = (year >= 0 ? year : year - 399) / 400;
    const unsigned yearOfEra = static_cast<unsigned>(year - era * 400);
    const unsigned dayOfYear =
        (153 * (month > 2 ? month - 3 : month + 9) + 2) / 5 + day - 1;
    const unsigned dayOfEra =
        yearOfEra * 365 + yearOfEra / 4 - yearOfEra / 100 + dayOfYear;
    return static_cast<long long>(era) * 146097LL + static_cast<long long>(dayOfEra) - 719468LL;
}

double parseEpochJulianDate(const std::string& epoch) {
    int year = 0;
    int month = 0;
    int day = 0;
    int hour = 0;
    int minute = 0;
    double second = 0.0;
    char trailing = '\0';
    const int parsed = std::sscanf(
        epoch.c_str(), "%4d-%2d-%2dT%2d:%2d:%lf%c",
        &year, &month, &day, &hour, &minute, &second, &trailing);
    if (parsed != 7 || trailing != 'Z' ||
        month < 1 || month > 12 || day < 1 ||
        hour < 0 || hour > 23 || minute < 0 || minute > 59 ||
        second < 0.0 || second >= 60.0) {
        throw std::runtime_error("Epoch must be an ISO-8601 UTC value such as 2026-12-01T00:00:00Z");
    }
    const bool leapYear = year % 4 == 0 && (year % 100 != 0 || year % 400 == 0);
    const std::array<int, 12> monthDays = {
        31, leapYear ? 29 : 28, 31, 30, 31, 30,
        31, 31, 30, 31, 30, 31};
    if (day > monthDays[static_cast<std::size_t>(month - 1)]) {
        throw std::runtime_error("Epoch contains an invalid calendar date");
    }

    const auto days = daysFromCivil(year, static_cast<unsigned>(month), static_cast<unsigned>(day));
    const double secondsSinceEpoch =
        static_cast<double>(days) * 86400.0 + hour * 3600.0 + minute * 60.0 + second;
    return 2440587.5 + secondsSinceEpoch / 86400.0;
}

std::vector<Satellite> readTles(
    const std::string& path,
    int requestedCount,
    double targetJulianDate,
    TleCatalogStats* catalogStats = nullptr) {
    std::ifstream input(path);
    if (!input) throw std::runtime_error("Could not open TLE input: " + path);

    std::vector<Satellite> satellites;
    std::unordered_map<std::string, std::size_t> selectedIndexById;
    std::unordered_map<std::string, std::vector<TleRecordVersion>> recordsById;
    TleCatalogStats stats;
    std::string line;
    std::string name;
    while (std::getline(input, line)) {
        line = trim(line);
        if (line.empty()) continue;
        if (line.rfind("1 ", 0) != 0) {
            name = line.rfind("0 ", 0) == 0 ? trim(line.substr(2)) : line;
            continue;
        }
        stats.totalRecords += 1;

        const std::string line1 = line;
        std::string line2;
        while (std::getline(input, line2)) {
            line2 = trim(line2);
            if (!line2.empty()) break;
        }
        if (line2.rfind("2 ", 0) != 0) {
            throw std::runtime_error("Malformed TLE record following line 1: " + line1);
        }

        const std::string id1 = line1.size() >= 7 ? trim(line1.substr(2, 5)) : "";
        const std::string id2 = line2.size() >= 7 ? trim(line2.substr(2, 5)) : "";
        if (!validNoradId(id1) || id1 != id2) {
            throw std::runtime_error("Missing or mismatched NORAD Catalog ID in TLE record: " + line1);
        }
        if (!validTleChecksum(line1) || !validTleChecksum(line2)) {
            throw std::runtime_error("Invalid TLE checksum for NORAD Catalog ID " + id1);
        }

        std::string mutableLine1 = line1;
        std::string mutableLine2 = line2;
        TLE parsedTle;
        parsedTle.parseLines(mutableLine1.data(), mutableLine2.data());
        const double tleJulianDate = parsedTle.rec.jdsatepoch + parsedTle.rec.jdsatepochF;
        if (!std::isfinite(tleJulianDate)) {
            throw std::runtime_error("Invalid TLE epoch for NORAD Catalog ID " + id1);
        }
        auto& versions = recordsById[id1];
        const auto exactDuplicate = std::find_if(
            versions.begin(), versions.end(),
            [&](const TleRecordVersion& record) {
                return record.line1 == line1 && record.line2 == line2;
            });
        if (exactDuplicate != versions.end()) {
            stats.exactDuplicatesRemoved += 1;
            name.clear();
            continue;
        }
        const auto conflictingEpoch = std::find_if(
            versions.begin(), versions.end(),
            [&](const TleRecordVersion& record) {
                return std::abs(record.epochJulianDate - tleJulianDate) <= 1e-12;
            });
        if (conflictingEpoch != versions.end()) {
            throw std::runtime_error(
                "Conflicting TLE records share NORAD Catalog ID " + id1 + " at the same epoch");
        }

        Satellite satellite;
        satellite.id = id1;
        satellite.name = name.empty() ? ("NORAD-" + id1) : name;
        satellite.tle = parsedTle;

        const auto selected = selectedIndexById.find(id1);
        if (selected == selectedIndexById.end()) {
            selectedIndexById.emplace(id1, satellites.size());
            satellites.push_back(std::move(satellite));
        } else {
            stats.alternateEpochsSkipped += 1;
            Satellite& current = satellites[selected->second];
            const double currentEpoch =
                current.tle.rec.jdsatepoch + current.tle.rec.jdsatepochF;
            if (std::abs(tleJulianDate - targetJulianDate) <
                std::abs(currentEpoch - targetJulianDate)) {
                current = std::move(satellite);
            }
        }
        versions.push_back({line1, line2, tleJulianDate});
        name.clear();
    }

    stats.uniqueNoradIds = satellites.size();
    if (catalogStats) *catalogStats = stats;
    if (requestedCount < 1 || static_cast<int>(satellites.size()) < requestedCount) {
        throw std::runtime_error(
            "Requested " + std::to_string(requestedCount) + " unique satellites, but only found " +
            std::to_string(satellites.size()) + " unique valid TLE records");
    }
    satellites.resize(static_cast<std::size_t>(requestedCount));
    return satellites;
}

double minutesSinceTleEpoch(const TLE& tle, double targetJulianDate) {
    const double tleJulianDate = tle.rec.jdsatepoch + tle.rec.jdsatepochF;
    return (targetJulianDate - tleJulianDate) * 1440.0;
}

template <typename Function>
std::pair<std::vector<Position>, double> timedPropagation(
    const std::vector<Satellite>& satellites,
    double targetJulianDate,
    bool parallel,
    int threadCount,
    Function&& onElapsed) {
    std::vector<TLE> records;
    records.reserve(satellites.size());
    for (const auto& satellite : satellites) records.push_back(satellite.tle);
    std::vector<Position> positions(satellites.size());

    omp_set_dynamic(0);
    const auto start = std::chrono::steady_clock::now();
#pragma omp parallel for schedule(static) num_threads(threadCount) if (parallel)
    for (long long index = 0; index < static_cast<long long>(records.size()); ++index) {
        auto& tle = records[static_cast<std::size_t>(index)];
        double position[3]{};
        double velocity[3]{};
        tle.getRV(minutesSinceTleEpoch(tle, targetJulianDate), position, velocity);
        const bool valid = tle.sgp4Error == 0 &&
            std::isfinite(position[0]) && std::isfinite(position[1]) && std::isfinite(position[2]);
        positions[static_cast<std::size_t>(index)] =
            {{position[0], position[1], position[2]}, valid};
    }
    const auto end = std::chrono::steady_clock::now();
    const double elapsedMs =
        std::chrono::duration<double, std::milli>(end - start).count();
    onElapsed(elapsedMs);
    return {std::move(positions), elapsedMs};
}

double positionErrorKm(const Position& left, const Position& right) {
    if (!left.valid && !right.valid) return 0.0;
    if (left.valid != right.valid) return std::numeric_limits<double>::infinity();
    double sum = 0.0;
    for (int axis = 0; axis < 3; ++axis) {
        const double difference = left.xyz[axis] - right.xyz[axis];
        sum += difference * difference;
    }
    return std::sqrt(sum);
}

double validatePositions(
    const std::vector<Position>& actual,
    const std::vector<Position>& expected,
    double toleranceKm,
    const std::string& label) {
    if (actual.size() != expected.size()) {
        throw std::runtime_error(label + " validation failed: result counts differ");
    }
    double maximumErrorKm = 0.0;
    for (std::size_t index = 0; index < actual.size(); ++index) {
        const double error = positionErrorKm(actual[index], expected[index]);
        maximumErrorKm = std::max(maximumErrorKm, error);
        if (error > toleranceKm) {
            throw std::runtime_error(
                label + " validation failed for satellite index " + std::to_string(index) +
                ": position error " + std::to_string(error) + " km exceeds " +
                std::to_string(toleranceKm) + " km");
        }
    }
    return maximumErrorKm;
}

std::vector<PairIndex> gridCandidates(
    const std::vector<Position>& positions,
    double cellSizeKm) {
    using Cell = std::tuple<long long, long long, long long>;
    std::map<Cell, std::vector<int>> cells;
    for (std::size_t index = 0; index < positions.size(); ++index) {
        if (!positions[index].valid) continue;
        const auto& xyz = positions[index].xyz;
        const Cell cell{
            static_cast<long long>(std::floor(xyz[0] / cellSizeKm)),
            static_cast<long long>(std::floor(xyz[1] / cellSizeKm)),
            static_cast<long long>(std::floor(xyz[2] / cellSizeKm))};
        cells[cell].push_back(static_cast<int>(index));
    }

    std::vector<PairIndex> candidates;
    for (const auto& entry : cells) {
        const auto [cx, cy, cz] = entry.first;
        for (long long dx = -1; dx <= 1; ++dx) {
            for (long long dy = -1; dy <= 1; ++dy) {
                for (long long dz = -1; dz <= 1; ++dz) {
                    const auto neighbor = cells.find({cx + dx, cy + dy, cz + dz});
                    if (neighbor == cells.end()) continue;
                    for (const int a : entry.second) {
                        for (const int b : neighbor->second) {
                            if (a < b) candidates.push_back({a, b});
                        }
                    }
                }
            }
        }
    }
    std::sort(candidates.begin(), candidates.end(), [](const PairIndex& left, const PairIndex& right) {
        return left.a != right.a ? left.a < right.a : left.b < right.b;
    });
    candidates.erase(
        std::unique(candidates.begin(), candidates.end(), [](const PairIndex& left, const PairIndex& right) {
            return left.a == right.a && left.b == right.b;
        }),
        candidates.end());
    return candidates;
}

bool collisionForPair(
    const std::vector<Position>& positions,
    int a,
    int b,
    double thresholdSquared,
    Collision& result,
    const std::vector<std::string>* satIds = nullptr) {
    if (a == b || a < 0 || b < 0) return false;
    if (static_cast<std::size_t>(a) >= positions.size() ||
        static_cast<std::size_t>(b) >= positions.size()) {
        return false;
    }
    if (satIds) {
        if (static_cast<std::size_t>(a) >= satIds->size() ||
            static_cast<std::size_t>(b) >= satIds->size() ||
            (*satIds)[static_cast<std::size_t>(a)].empty() ||
            (*satIds)[static_cast<std::size_t>(b)].empty() ||
            (*satIds)[static_cast<std::size_t>(a)] == (*satIds)[static_cast<std::size_t>(b)]) {
            return false;
        }
        if ((*satIds)[static_cast<std::size_t>(a)] >
            (*satIds)[static_cast<std::size_t>(b)]) {
            std::swap(a, b);
        }
    } else if (a > b) {
        std::swap(a, b);
    }
    const auto idxA = static_cast<std::size_t>(a);
    const auto idxB = static_cast<std::size_t>(b);
    const auto& first = positions[idxA];
    const auto& second = positions[idxB];
    if (!first.valid || !second.valid) return false;
    if (!std::isfinite(first.xyz[0]) || !std::isfinite(first.xyz[1]) || !std::isfinite(first.xyz[2]) ||
        !std::isfinite(second.xyz[0]) || !std::isfinite(second.xyz[1]) || !std::isfinite(second.xyz[2])) {
        return false;
    }
    double distanceSquared = 0.0;
    for (int axis = 0; axis < 3; ++axis) {
        const double difference = first.xyz[axis] - second.xyz[axis];
        distanceSquared += difference * difference;
    }
    if (!std::isfinite(distanceSquared) || distanceSquared > thresholdSquared) return false;
    const std::string idA = satIds ? (*satIds)[idxA] : std::to_string(a);
    const std::string idB = satIds ? (*satIds)[idxB] : std::to_string(b);
    result = {a, b, std::sqrt(distanceSquared), idA, idB};
    return true;
}

std::vector<Collision> collide(
    const std::vector<Position>& positions,
    double thresholdKm,
    const std::string& algorithm,
    bool parallel,
    int threadCount,
    double* elapsedMs,
    std::size_t* candidatesChecked = nullptr,
    const std::vector<std::string>* satIds = nullptr) {
    const auto start = std::chrono::steady_clock::now();
    if (!std::isfinite(thresholdKm) || thresholdKm <= 0.0 || positions.size() < 2) {
        if (candidatesChecked) *candidatesChecked = 0;
        if (elapsedMs) {
            const auto end = std::chrono::steady_clock::now();
            *elapsedMs = std::chrono::duration<double, std::milli>(end - start).count();
        }
        return {};
    }
    if (satIds) {
        if (satIds->size() < positions.size()) {
            throw std::invalid_argument("Satellite ID list does not cover every position");
        }
        std::unordered_set<std::string> uniqueIds;
        for (std::size_t index = 0; index < positions.size(); ++index) {
            if ((*satIds)[index].empty() || !uniqueIds.insert((*satIds)[index]).second) {
                throw std::invalid_argument(
                    "Satellite IDs must be present and unique before collision screening");
            }
        }
    }

    std::vector<PairIndex> candidates;
    if (algorithm == "spatial_grid") candidates = gridCandidates(positions, thresholdKm);
    if (candidatesChecked) {
        *candidatesChecked = algorithm == "brute_force"
            ? positions.size() * (positions.size() - 1) / 2
            : candidates.size();
    }

    const int localCount = parallel ? threadCount : 1;
    std::vector<std::vector<Collision>> localResults(static_cast<std::size_t>(localCount));
    const double thresholdSquared = thresholdKm * thresholdKm;
    const long long count = static_cast<long long>(positions.size());

    if (parallel) {
        omp_set_dynamic(0);
#pragma omp parallel num_threads(threadCount)
        {
            auto& output = localResults[static_cast<std::size_t>(omp_get_thread_num())];
            if (algorithm == "brute_force") {
#pragma omp for schedule(static)
                for (long long a = 0; a < count; ++a) {
                    for (long long b = a + 1; b < count; ++b) {
                        Collision collision{};
                        if (collisionForPair(positions, static_cast<int>(a), static_cast<int>(b),
                                             thresholdSquared, collision, satIds)) {
                            output.push_back(collision);
                        }
                    }
                }
            } else {
#pragma omp for schedule(static)
                for (long long index = 0; index < static_cast<long long>(candidates.size()); ++index) {
                    const auto pair = candidates[static_cast<std::size_t>(index)];
                    Collision collision{};
                    if (collisionForPair(positions, pair.a, pair.b, thresholdSquared, collision, satIds)) {
                        output.push_back(collision);
                    }
                }
            }
        }
    } else {
        auto& output = localResults.front();
        if (algorithm == "brute_force") {
            for (long long a = 0; a < count; ++a) {
                for (long long b = a + 1; b < count; ++b) {
                    Collision collision{};
                    if (collisionForPair(positions, static_cast<int>(a), static_cast<int>(b),
                                         thresholdSquared, collision, satIds)) {
                        output.push_back(collision);
                    }
                }
            }
        } else {
            for (const auto& pair : candidates) {
                Collision collision{};
                if (collisionForPair(positions, pair.a, pair.b, thresholdSquared, collision, satIds)) {
                    output.push_back(collision);
                }
            }
        }
    }

    std::vector<Collision> result;
    for (auto& local : localResults) {
        result.insert(result.end(), local.begin(), local.end());
    }
    std::sort(result.begin(), result.end(), [](const Collision& left, const Collision& right) {
        if (left.satelliteIdA != right.satelliteIdA) {
            return left.satelliteIdA < right.satelliteIdA;
        }
        return left.satelliteIdB < right.satelliteIdB;
    });
    result.erase(
        std::unique(result.begin(), result.end(), [](const Collision& left, const Collision& right) {
            return left.satelliteIdA == right.satelliteIdA &&
                   left.satelliteIdB == right.satelliteIdB;
        }),
        result.end());
    const auto end = std::chrono::steady_clock::now();
    *elapsedMs = std::chrono::duration<double, std::milli>(end - start).count();
    return result;
}

double median(std::vector<double> values) {
    std::sort(values.begin(), values.end());
    const auto middle = values.size() / 2;
    return values.size() % 2 == 0
        ? (values[middle - 1] + values[middle]) / 2.0
        : values[middle];
}

template <typename Function>
TimedRuns measurePropagation(int repetitions, Function&& function) {
    TimedRuns result;
    result.samples.reserve(static_cast<std::size_t>(repetitions));
    for (int repetition = 0; repetition < repetitions; ++repetition) {
        auto run = function();
        result.samples.push_back(run.second);
        result.output = std::move(run.first);
    }
    const auto bounds = std::minmax_element(result.samples.begin(), result.samples.end());
    result.medianMs = median(result.samples);
    result.variationMs = *bounds.second - *bounds.first;
    return result;
}

template <typename Function>
CollisionRuns measureCollisions(int repetitions, Function&& function) {
    CollisionRuns result;
    result.samples.reserve(static_cast<std::size_t>(repetitions));
    for (int repetition = 0; repetition < repetitions; ++repetition) {
        double elapsedMs = 0.0;
        result.output = function(&elapsedMs);
        result.samples.push_back(elapsedMs);
    }
    const auto bounds = std::minmax_element(result.samples.begin(), result.samples.end());
    result.medianMs = median(result.samples);
    result.variationMs = *bounds.second - *bounds.first;
    return result;
}

bool sameCollisions(
    const std::vector<Collision>& left,
    const std::vector<Collision>& right,
    double toleranceKm) {
    if (left.size() != right.size()) return false;
    for (std::size_t index = 0; index < left.size(); ++index) {
        if (left[index].satelliteIdA != right[index].satelliteIdA ||
            left[index].satelliteIdB != right[index].satelliteIdB ||
            left[index].a != right[index].a || left[index].b != right[index].b ||
            std::abs(left[index].distanceKm - right[index].distanceKm) > toleranceKm) {
            return false;
        }
    }
    return true;
}

std::string uniqueBenchmarkId(const Options& options) {
    const auto now = std::chrono::high_resolution_clock::now().time_since_epoch().count();
    return "oure-" + options.workload + "-" + std::to_string(options.count) + "-" +
           std::to_string(now);
}

void appendRows(
    const Options& options,
    const std::string& benchmarkId,
    const std::string& algorithm,
    const std::string& implementation,
    int threadCount,
    const TimedRuns& runs,
    double speedup,
    const std::string& validationStatus) {
    const std::filesystem::path path(options.resultsPath);
    if (path.has_parent_path()) std::filesystem::create_directories(path.parent_path());
    const bool writeHeader = !std::filesystem::exists(path) || std::filesystem::file_size(path) == 0;
    std::ofstream output(path, std::ios::app);
    if (!output) throw std::runtime_error("Could not write result CSV: " + path.string());
    if (writeHeader) output << resultsHeader << '\n';

    const double efficiency = threadCount > 0 ? speedup / threadCount * 100.0 : 0.0;
    const auto timestamp = csvEscape(timestampUtc());
    const auto hardware = csvEscape(hardwareInfo());
    const auto compiler = csvEscape(compilerInfo());
    for (std::size_t index = 0; index < runs.samples.size(); ++index) {
        output << csvEscape(benchmarkId) << ',' << timestamp << ','
               << csvEscape(options.workload) << ',' << csvEscape(algorithm) << ','
               << csvEscape(implementation) << ',' << options.count << ','
               << csvEscape(options.epoch) << ',' << std::fixed << std::setprecision(3)
               << options.thresholdKm << ',' << threadCount << ',' << (index + 1) << ','
               << std::setprecision(6) << runs.samples[index] << ',' << runs.medianMs << ','
               << runs.variationMs << ',' << speedup << ',' << efficiency << ','
               << csvEscape(validationStatus) << ',' << hardware << ',' << compiler << '\n';
    }
}

void appendRows(
    const Options& options,
    const std::string& benchmarkId,
    const std::string& algorithm,
    const std::string& implementation,
    int threadCount,
    const CollisionRuns& runs,
    double speedup,
    const std::string& validationStatus) {
    TimedRuns timing;
    timing.samples = runs.samples;
    timing.medianMs = runs.medianMs;
    timing.variationMs = runs.variationMs;
    appendRows(options, benchmarkId, algorithm, implementation, threadCount, timing,
               speedup, validationStatus);
}

void writePositions(
    const std::string& path,
    const std::vector<Satellite>& satellites,
    const std::vector<Position>& positions) {
    if (path.empty()) return;
    std::filesystem::path outputPath(path);
    if (outputPath.has_parent_path()) std::filesystem::create_directories(outputPath.parent_path());
    std::ofstream output(path);
    if (!output) throw std::runtime_error("Could not write propagation position file: " + path);
    output << "catalog_index,satellite_id,name,x_km,y_km,z_km\n";
    output << std::setprecision(12);
    for (std::size_t index = 0; index < satellites.size(); ++index) {
        const auto& position = positions[index];
        output << index << ',' << csvEscape(satellites[index].id) << ','
               << csvEscape(satellites[index].name) << ',';
        if (position.valid) {
            output << position.xyz[0] << ',' << position.xyz[1] << ',' << position.xyz[2];
        } else {
            output << "NaN,NaN,NaN";
        }
        output << '\n';
    }
}

void skipReferenceHeader(std::ifstream& input) {
    std::string header;
    if (!std::getline(input, header)) throw std::runtime_error("JavaScript reference CSV is empty");
}

std::vector<Position> validateReferenceFile(
    const std::string& path,
    const std::vector<Satellite>& satellites,
    const std::vector<Position>& sequential,
    double toleranceKm) {
    std::ifstream input(path);
    if (!input) throw std::runtime_error("Could not open JavaScript reference file: " + path);
    skipReferenceHeader(input);
    std::vector<Position> reference;
    reference.reserve(satellites.size());

    for (std::size_t index = 0; index < satellites.size(); ++index) {
        std::string line;
        if (!std::getline(input, line)) {
            throw std::runtime_error("JavaScript reference has fewer rows than the selected TLE set");
        }
        std::stringstream row(line);
        std::string id;
        std::string x;
        std::string y;
        std::string z;
        if (!std::getline(row, id, ',') || !std::getline(row, x, ',') ||
            !std::getline(row, y, ',') || !std::getline(row, z, ',')) {
            throw std::runtime_error("Malformed JavaScript reference row " + std::to_string(index + 2));
        }
        if (trim(id) != satellites[index].id) {
            throw std::runtime_error("Satellite ID mismatch in JavaScript reference at row " +
                                     std::to_string(index + 2));
        }
        Position position;
        position.xyz = {std::stod(x), std::stod(y), std::stod(z)};
        position.valid = std::isfinite(position.xyz[0]) &&
                         std::isfinite(position.xyz[1]) &&
                         std::isfinite(position.xyz[2]);
        reference.push_back(position);
    }
    validatePositions(sequential, reference, toleranceKm, "JavaScript SGP4");
    return reference;
}

Options parseOptions(int argc, char** argv) {
    Options options;
    for (int index = 1; index < argc; ++index) {
        const std::string key = argv[index];
        if (key == "--help") {
            std::cout << "Usage: hpc-benchmark --workload propagation|collisions "
                         "--implementation sequential|openmp --algorithm sgp4|brute_force|spatial_grid "
                         "--tle FILE --epoch ISO-8601 --count N --threads N --repetitions N "
                         "--threshold-km KM --js-reference FILE --results FILE "
                         "[--positions-out FILE] [--tolerance-km KM]\n";
            std::exit(0);
        }
        if (index + 1 >= argc) throw std::runtime_error("Missing value after " + key);
        const std::string value = argv[++index];
        if (key == "--workload") options.workload = value;
        else if (key == "--implementation") options.implementation = value;
        else if (key == "--algorithm") options.algorithm = value;
        else if (key == "--tle") options.tlePath = value;
        else if (key == "--epoch") options.epoch = value;
        else if (key == "--js-reference") options.referencePath = value;
        else if (key == "--results") options.resultsPath = value;
        else if (key == "--positions-out") options.positionsPath = value;
        else if (key == "--count") options.count = std::stoi(value);
        else if (key == "--threads") options.threads = std::stoi(value);
        else if (key == "--repetitions") options.repetitions = std::stoi(value);
        else if (key == "--threshold-km") options.thresholdKm = std::stod(value);
        else if (key == "--tolerance-km") options.toleranceKm = std::stod(value);
        else throw std::runtime_error("Unknown option: " + key);
    }

    if (options.workload != "propagation" && options.workload != "collisions") {
        throw std::runtime_error("--workload must be propagation or collisions");
    }
    if (options.implementation != "sequential" && options.implementation != "openmp") {
        throw std::runtime_error("--implementation must be sequential or openmp");
    }
    if (options.workload == "propagation" && options.algorithm != "sgp4") {
        throw std::runtime_error("Propagation algorithm must be sgp4");
    }
    if (options.workload == "collisions" &&
        options.algorithm != "brute_force" && options.algorithm != "spatial_grid") {
        throw std::runtime_error("Collision algorithm must be brute_force or spatial_grid");
    }
    if (options.tlePath.empty() || options.epoch.empty() || options.referencePath.empty()) {
        throw std::runtime_error("--tle, --epoch, and --js-reference are required");
    }
    if (options.count < 1 || options.threads < 1 || options.repetitions < 5 ||
        !std::isfinite(options.thresholdKm) || options.thresholdKm <= 0.0 ||
        !std::isfinite(options.toleranceKm) || options.toleranceKm <= 0.0) {
        throw std::runtime_error("Count, threads, and tolerance must be positive; repetitions must be at least 5");
    }
    if (options.threads > omp_get_num_procs()) {
        throw std::runtime_error("Requested thread count exceeds the CPU resources visible to this process");
    }
    return options;
}

void runBenchmark(const Options& options) {
    const double epochJulian = parseEpochJulianDate(options.epoch);
    TleCatalogStats catalogStats;
    const auto satellites =
        readTles(options.tlePath, options.count, epochJulian, &catalogStats);
    std::cout << "TLE catalog: " << catalogStats.uniqueNoradIds
              << " unique NORAD IDs from " << catalogStats.totalRecords
              << " records; removed " << catalogStats.exactDuplicatesRemoved
              << " exact duplicates and selected among "
              << catalogStats.alternateEpochsSkipped
              << " alternate epochs nearest " << options.epoch << '\n';
    std::vector<std::string> satelliteIds;
    satelliteIds.reserve(satellites.size());
    for (const auto& satellite : satellites) satelliteIds.push_back(satellite.id);
    const auto referenceProbe = timedPropagation(
        satellites, epochJulian, false, 1, [](double) {}).first;
    const auto jsReference =
        validateReferenceFile(options.referencePath, satellites, referenceProbe, options.toleranceKm);
    std::cout << "Validated C++ SGP4 against JavaScript satellite.js (tolerance "
              << options.toleranceKm << " km)\n";
    const auto benchmarkId = uniqueBenchmarkId(options);

    if (options.workload == "propagation") {
        auto sequential = measurePropagation(options.repetitions, [&]() {
            return timedPropagation(satellites, epochJulian, false, 1, [](double) {});
        });
        validatePositions(sequential.output, jsReference, options.toleranceKm, "Sequential propagation");

        TimedRuns parallel;
        if (options.implementation == "openmp") {
            const auto openmpProbe =
                timedPropagation(satellites, epochJulian, true, options.threads, [](double) {});
            validatePositions(openmpProbe.first, sequential.output, options.toleranceKm,
                              "OpenMP versus sequential propagation");
            parallel = measurePropagation(options.repetitions, [&]() {
                return timedPropagation(satellites, epochJulian, true, options.threads, [](double) {});
            });
            validatePositions(parallel.output, sequential.output, options.toleranceKm,
                              "Timed OpenMP versus sequential propagation");
        }

        if (!options.positionsPath.empty()) {
            writePositions(options.positionsPath, satellites,
                           options.implementation == "openmp" ? parallel.output : sequential.output);
        }
        appendRows(options, benchmarkId, "sgp4", "sequential_cpp", 1, sequential, 1.0,
                   "PASS_JS_SGP4");
        if (options.implementation == "openmp") {
            const double speedup = sequential.medianMs / std::max(parallel.medianMs, 1e-12);
            appendRows(options, benchmarkId, "sgp4", "openmp_cpp", options.threads,
                       parallel, speedup, "PASS_JS_AND_SEQUENTIAL");
        }
        std::cout << "Propagation benchmark written to " << options.resultsPath << '\n';
    } else {
        auto sequentialPositions = measurePropagation(1, [&]() {
            return timedPropagation(satellites, epochJulian, false, 1, [](double) {});
        }).output;
        validatePositions(sequentialPositions, jsReference, options.toleranceKm, "Collision input propagation");

        if (options.algorithm == "spatial_grid") {
            if (satellites.size() > 20000) {
                throw std::runtime_error(
                    "Full brute-force grid validation is capped at 20,000 satellites; reduce --count");
            }
            double bruteElapsed = 0.0;
            const auto bruteReference =
                collide(sequentialPositions, options.thresholdKm, "brute_force", false, 1,
                        &bruteElapsed, nullptr, &satelliteIds);
            double gridElapsed = 0.0;
            const auto gridReference =
                collide(sequentialPositions, options.thresholdKm, "spatial_grid", false, 1,
                        &gridElapsed, nullptr, &satelliteIds);
            if (!sameCollisions(bruteReference, gridReference, 1e-9)) {
                throw std::runtime_error("Spatial-grid results do not match brute-force results");
            }
        }

        double probeElapsed = 0.0;
        auto sequentialProbe = collide(sequentialPositions, options.thresholdKm, options.algorithm,
                                       false, 1, &probeElapsed, nullptr, &satelliteIds);
        CollisionRuns sequential;
        if (options.implementation == "openmp") {
            double openmpProbeElapsed = 0.0;
            const auto openmpProbe =
                collide(sequentialPositions, options.thresholdKm, options.algorithm,
                        true, options.threads, &openmpProbeElapsed, nullptr, &satelliteIds);
            if (!sameCollisions(sequentialProbe, openmpProbe, 1e-9)) {
                throw std::runtime_error("OpenMP collision results do not match sequential results");
            }
        }

        sequential = measureCollisions(options.repetitions, [&](double* elapsed) {
            return collide(sequentialPositions, options.thresholdKm, options.algorithm, false, 1,
                           elapsed, nullptr, &satelliteIds);
        });
        CollisionRuns parallel;
        if (options.implementation == "openmp") {
            parallel = measureCollisions(options.repetitions, [&](double* elapsed) {
                return collide(sequentialPositions, options.thresholdKm, options.algorithm,
                               true, options.threads, elapsed, nullptr, &satelliteIds);
            });
            if (!sameCollisions(sequential.output, parallel.output, 1e-9)) {
                throw std::runtime_error("Timed OpenMP collisions differ from sequential collisions");
            }
        }

        appendRows(options, benchmarkId, options.algorithm, "sequential_cpp", 1, sequential,
                   1.0, "PASS_JS_AND_BRUTE_FORCE");
        if (options.implementation == "openmp") {
            const double speedup = sequential.medianMs / std::max(parallel.medianMs, 1e-12);
            appendRows(options, benchmarkId, options.algorithm, "openmp_cpp", options.threads,
                       parallel, speedup, "PASS_JS_AND_SEQUENTIAL");
        }
        std::cout << "Collision benchmark found " << sequential.output.size()
                  << " pair(s); results written to " << options.resultsPath << '\n';
    }
}

void runCollisionSelfTests() {
    const double invalid = std::numeric_limits<double>::quiet_NaN();
    const std::vector<Position> positions = {
        {{0.0, 0.0, 0.0}, true},
        {{1.0, 0.0, 0.0}, true},
        {{1.5, 0.0, 0.0}, true},
        {{1000.0, 1000.0, 1000.0}, true},
        {{invalid, invalid, invalid}, false},
    };
    const int threads = std::max(1, std::min(4, omp_get_num_procs()));
    const std::vector<std::string> satelliteIds = {
        "10001", "10002", "10003", "10004", "10005"};
    double elapsedMs = 0.0;
    const auto bruteSequential =
        collide(positions, 2.0, "brute_force", false, 1, &elapsedMs, nullptr, &satelliteIds);
    const auto gridSequential =
        collide(positions, 2.0, "spatial_grid", false, 1, &elapsedMs, nullptr, &satelliteIds);
    const auto bruteParallel =
        collide(positions, 2.0, "brute_force", true, threads, &elapsedMs, nullptr, &satelliteIds);
    const auto gridParallel =
        collide(positions, 2.0, "spatial_grid", true, threads, &elapsedMs, nullptr, &satelliteIds);

    if (bruteSequential.size() != 3 ||
        !sameCollisions(bruteSequential, gridSequential, 1e-12) ||
        !sameCollisions(bruteSequential, bruteParallel, 1e-12) ||
        !sameCollisions(bruteSequential, gridParallel, 1e-12)) {
        throw std::runtime_error("Native collision self-test failed");
    }
    auto mismatchedIdentity = bruteSequential;
    mismatchedIdentity.front().satelliteIdA = "99999";
    if (sameCollisions(bruteSequential, mismatchedIdentity, 1e-12)) {
        throw std::runtime_error("Collision parity accepted a mismatched NORAD ID");
    }

    // Test self-comparison & identical NORAD ID rejection & reversed pair canonicalization
    Collision c{};
    if (collisionForPair(positions, 0, 0, 4.0, c)) {
        throw std::runtime_error("Self-comparison test failed");
    }
    if (!collisionForPair(positions, 2, 0, 4.0, c) || c.a != 0 || c.b != 2) {
        throw std::runtime_error("Reversed pair canonicalization test failed");
    }
    const std::vector<std::string> reverseCatalogIds = {
        "10002", "10001", "10003", "10004", "10005"};
    if (!collisionForPair(positions, 0, 1, 4.0, c, &reverseCatalogIds) ||
        c.a != 1 || c.b != 0 || c.satelliteIdA != "10001" ||
        c.satelliteIdB != "10002") {
        throw std::runtime_error("NORAD-ID pair canonicalization test failed");
    }
    const std::vector<std::string> dupIds = {"10001", "10001", "10002", "10003", "10004"};
    if (collisionForPair(positions, 0, 1, 4.0, c, &dupIds)) {
        throw std::runtime_error("Identical NORAD ID rejection test failed");
    }
    bool duplicateCatalogRejected = false;
    try {
        collide(positions, 2.0, "spatial_grid", true, threads, &elapsedMs, nullptr, &dupIds);
    } catch (const std::invalid_argument&) {
        duplicateCatalogRejected = true;
    }
    if (!duplicateCatalogRejected) {
        throw std::runtime_error("Duplicate NORAD IDs were accepted by collision screening");
    }

    std::cout << "PASS: unique-pair, self-check, identical-ID, reversed-pair, invalid-position, spatial-grid, and OpenMP parity tests\n";
}

}  // namespace

int main(int argc, char** argv) {
    try {
        if (argc == 2 && std::string(argv[1]) == "--self-test") {
            runCollisionSelfTests();
            return 0;
        }
        const auto options = parseOptions(argc, argv);
        runBenchmark(options);
        return 0;
    } catch (const std::exception& error) {
        std::cerr << "HPC benchmark error: " << error.what() << '\n';
        return 1;
    }
}
